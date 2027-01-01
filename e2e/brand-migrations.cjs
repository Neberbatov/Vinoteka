'use strict';

// Standalone SQL integration. Requires @electric-sql/pglite and the private base
// schema path as VINOTEKA_STORAGE_SQL; creates only isolated in-memory databases.
const assert = require('node:assert/strict');
const { readFile } = require('node:fs/promises');
const { resolve } = require('node:path');
const { test } = require('node:test');
const { PGlite } = require('@electric-sql/pglite');

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const id = n => `33333333-3333-4333-8333-${String(n).padStart(12, '0')}`;
const label = { name:'Цвайгельт', brand:'CHATEAU TAMAGNE', winery:'ООО «Кубань-Вино»', year:'2024' };
const migration = name => readFile(resolve(__dirname,'../scripts',name),'utf8');

async function base(t) {
  const db = new PGlite(); t.after(() => db.close());
  await db.exec(`
    create role anon; create role authenticated; create role service_role; create role vinoteka_pairing_bot;
    create schema auth; create table auth.users(id uuid primary key);
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
    grant usage on schema auth to authenticated;
    insert into auth.users values ('${A}'),('${B}');
    create schema storage;
    create table storage.buckets(id text primary key,name text,public boolean,file_size_limit int,allowed_mime_types text[]);
    create table storage.objects(bucket_id text,name text);
    create function storage.foldername(name text) returns text[] language sql immutable as $$ select string_to_array(name,'/') $$;
    create schema vinoteka_pairing; grant usage on schema vinoteka_pairing to vinoteka_pairing_bot,authenticated;
    create table vinoteka_pairing.links(owner_id uuid primary key,telegram_user_id bigint,telegram_chat_id bigint);
    insert into vinoteka_pairing.links values ('${A}',12,12),('${B}',13,13);
  `);
  await db.exec(await readFile(process.env.VINOTEKA_STORAGE_SQL,'utf8'));
  return db;
}

const value = async (db, query, args) => (await db.query(query,args)).rows[0].value;
const readEntries = (db,owner) => value(db,"select journal->'entries' as value from public.vinoteka_journals where owner_id=$1",[owner]);

test('additive catalog migration preserves legacy entries, recommends brand and restricts access', async t => {
  const db = await base(t);
  await db.query(`insert into public.vinoteka_catalog_wines (id,name,winery,publication_state) values ($1,'Legacy','Кубань','published')`,[id(1)]);
  const sql = await migration('vinoteka-catalog-brand.sql');
  await db.exec(sql);
  assert.deepEqual((await db.query('select brand,winery from public.vinoteka_catalog_wines where id=$1',[id(1)])).rows,[{brand:'',winery:'Кубань'}]);
  await db.query("insert into public.vinoteka_catalog_wines (id,name,brand,winery,vintage,publication_state) values ($1,$2,$3,$4,'2024','published')",[id(2),label.name,label.brand,label.winery]);
  await db.exec(await readFile(process.env.VINOTEKA_STORAGE_SQL,'utf8'));
  await db.exec(sql);
  await db.exec('set role anon');
  await assert.rejects(db.query('select brand from public.vinoteka_catalog_wines'),{code:'42501'});
  await assert.rejects(db.query('select public.vinoteka_recommend_catalog_wine($1)',[id(2)]),{code:'42501'});
  await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${A}'`);
  await db.query("insert into public.vinoteka_catalog_wines (id,name,brand) values ($1,'Pending',$2)",[id(3),label.brand]);
  await assert.rejects(db.query("insert into public.vinoteka_catalog_wines (name,brand,publication_state) values ('Not public',$1,'published')",[label.brand]),{code:'42501'});
  await assert.rejects(db.query("insert into public.vinoteka_catalog_wines (name,brand) values ('Too long',repeat('x',121))"),{code:'23514'});
  await assert.rejects(db.query('select public.vinoteka_recommend_catalog_wine($1)',[id(3)]),{code:'P0002'});
  assert.equal(await value(db,'select public.vinoteka_recommend_catalog_wine($1) as value',[id(2)]),'added');
  assert.equal(await value(db,'select public.vinoteka_recommend_catalog_wine($1) as value',[id(2)]),'already_recommended');
  assert.equal(await value(db,'select public.vinoteka_recommend_catalog_wine($1) as value',[id(1)]),'added');
  const [legacy,wine] = await readEntries(db,A);
  assert.equal(legacy.winery,'Кубань');assert.equal(legacy.brand,undefined);
  for (const [k,v] of Object.entries(label)) assert.equal(wine[k],v);
  for (const key of ['notes','price','rating','rating10','photoId','photoIds','submitted_by']) assert.ok(!Object.hasOwn(wine,key));
  await db.exec(`set request.jwt.claim.sub='${B}'`);
  assert.deepEqual((await db.query('select id from public.vinoteka_catalog_wines order by id')).rows,[{id:id(1)},{id:id(2)}]);
  assert.equal((await db.query('select owner_id from public.vinoteka_journals')).rows.length,0);
});

test('bot import supports legacy payloads and persists both fields only in the linked journal', async t => {
  const db = await base(t);
  if(process.env.VINOTEKA_PREVIOUS_BOT_SQL)await db.exec(await readFile(process.env.VINOTEKA_PREVIOUS_BOT_SQL,'utf8'));
  const sql = await migration('vinoteka-bot-import.sql');
  for(let run=0;run<2;run++) await db.exec(sql);
  const call = (chat,n,card) => value(db,'select vinoteka_pairing.import_wine($1,$2,$3) as value',[chat,id(n),card]);
  const {brand,...legacy} = label;
  await db.exec('set role authenticated');
  await assert.rejects(call(12,1,label),{code:'42501'});
  await db.exec('reset role; set role vinoteka_pairing_bot');
  await assert.rejects(db.query('select * from public.vinoteka_journals'),{code:'42501'});
  assert.equal(await call(14,1,label),'unlinked');
  assert.equal(await call(12,1,legacy),'added');
  await db.exec('reset role');
  await db.query("update public.vinoteka_journals set journal=jsonb_set(journal,'{entries,0,notes}','\"keep\"') where owner_id=$1",[A]);
  await db.exec('set role vinoteka_pairing_bot');
  assert.equal(await call(12,2,label),'moved');
  assert.equal(await call(12,2,label),'already_saved');
  assert.equal(await call(12,3,label),'already_tasted');
  assert.equal(await call(13,1,{...label,winery:'',rating10:'10',notes:'private',photoIds:['x']}),'added');
  assert.equal(await call(13,2,label),'ambiguous');
  assert.equal(await call(12,4,{...label,brand:{text:brand}}),'invalid');
  await db.exec('reset role');
  const [a] = await readEntries(db,A), [b] = await readEntries(db,B);
  for (const [k,v] of Object.entries(label)) assert.equal(a[k],v);
  assert.equal(a.id,id(1));assert.equal(a.status,'tasted');assert.equal(a.notes,'keep');
  assert.match(a.tastedAt,/\.\d{3}Z$/);
  assert.equal(b.brand,brand); assert.equal(b.winery,'');assert.equal(b.status,'wish');
  for (const key of ['rating10','notes','photoIds']) assert.ok(!Object.hasOwn(b,key));
});
