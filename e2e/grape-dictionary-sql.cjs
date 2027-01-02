const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFile}=require('node:fs/promises');
const {resolve}=require('node:path');
const {PGlite}=require('@electric-sql/pglite');
const sql=file=>readFile(resolve(__dirname,'../scripts',file),'utf8');

test('seed reruns preserve manual edits, app has read-only RPCs and bot has exact lookup only',async()=>{
 const db=new PGlite();
 try{
 await db.exec(`create role anon; create role authenticated; create role vinoteka_pairing_bot; create role outsider;
 create schema vinoteka_pairing; grant usage on schema vinoteka_pairing to vinoteka_pairing_bot;`);
 await db.exec(await sql('vinoteka-grape-dictionary.sql'));
 const seed=await sql('vinoteka-grape-seed.sql'); await db.exec(seed);
 const rows=(s,p)=>db.query(s,p).then(r=>r.rows);
 const first=await rows('select id,name,aliases,source_url from vinoteka_grapes order by id');
 assert.equal(first.length,134);
 assert.equal(first.reduce((sum,row)=>sum+row.aliases.length,0),693);
 const merlot=first.find(row=>row.name==='Мерло');assert.ok(merlot.aliases.includes('Merlot'));
 await db.query('update vinoteka_grapes set aliases=aliases||array[$1] where id=$2',['Мерлотест',merlot.id]);
 await db.exec("insert into vinoteka_grapes (id,name,aliases) values ('manual:demo','Тестовый',array['Demo','Общее']),('manual:demo2','Второй',array['Общее']);");
 await db.exec(seed);
 assert.equal((await rows('select id from vinoteka_grapes')).length,136);
 const exact="select vinoteka_grape_exact(array['MERLOT','Мерлотест','demo','Общее','Mer','неизвестный','Blanquette','Оджалеши']) as found";
 for(const role of ['anon','authenticated']){
   await db.exec(`set role ${role}`);
   for(const prefix of ['мер','Mer'])assert.equal((await rows('select name from vinoteka_grape_prefix($1)',[prefix]))[0].name,'Мерло');
   assert.deepEqual(await rows("select * from vinoteka_grape_prefix('%')"),[]);
   assert.deepEqual((await rows(exact))[0].found,['Мерло','Мерло','Тестовый',null,null,null,null,null]);
   await assert.rejects(rows('select * from vinoteka_grapes'),/permission denied/);
   await assert.rejects(rows("delete from vinoteka_grapes where id='manual:demo'"),/permission denied/);
   await db.exec('reset role');
 }
 await db.exec('set role vinoteka_pairing_bot');
 assert.equal((await rows(exact.replace('vinoteka_grape_exact','vinoteka_pairing.grape_exact')))[0].found[0],'Мерло');
 await assert.rejects(rows(exact),/permission denied/);
 await assert.rejects(rows("select * from vinoteka_grape_prefix('мер')"),/permission denied/);
 await assert.rejects(rows('select * from vinoteka_grapes'),/permission denied/);
 await db.exec('reset role; set role outsider');
 await assert.rejects(rows(exact),/permission denied/);
 } finally {await db.close();}
});
