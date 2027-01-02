'use strict';

// Standalone browser regression; not discovered by `node --test`.
// Install playwright-core and @sparticuz/chromium, or provide CHROMIUM_EXECUTABLE.
// VINOTEKA_ROOT can point to an archived baseline without changing this script.
const assert = require('node:assert/strict');
const { readFile } = require('node:fs/promises');
const { createServer } = require('node:http');
const { extname, resolve } = require('node:path');
const { test } = require('node:test');
const { setTimeout: delay } = require('node:timers/promises');
const { chromium, devices } = require('playwright-core');

const root = resolve(process.env.VINOTEKA_ROOT || resolve(__dirname, '..'));
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const emails = { [A]: 'first@example.test', [B]: 'second@example.test' };
const form = '#wineForm';
const allFields = {
  name: 'Офлайн Резерв', status: 'tasted', country: 'Италия', year: '2021',
  style: 'Красное', region: 'Пьемонт', grape: 'Неббиоло', brand: 'Учебный бренд', winery: 'Тестовая винодельня',
  wineType: 'Сухое', price: '1540.50', rating10: '8', date: '2026-03-19',
  notes: 'Вишня и чай', buyAt: 'https://example.test/shop', guide: 'Тестовый гид',
  score: '93', source: 'https://example.test/guide', guideNotes: 'Дать подышать',
  alcohol: '14 %', bottles: '4000', valueScore: '5 из 5', award: 'Золото',
  vineyard: 'Южный склон', production: 'Дубовая бочка', guideTasting: 'Слива и специи',
  guideSummary: 'Хорошо к выдержанному сыру',
};

async function startServer(t, assetRoot = () => root) {
  const server = createServer(async (req, res) => {
    const path = new URL(req.url, 'http://localhost').pathname;
    const file = path === '/' ? '/index.html' : path;
    const type = MIME[extname(file)];
    try {
      if (!type || !/^\/[\w.-]+$/.test(file)) throw Error('Not a shell asset');
      const content = await readFile(resolve(assetRoot(), `.${file}`));
      res.writeHead(200, { 'Content-Type': type }).end(content);
    } catch { res.writeHead(404).end(); }
  });
  await new Promise((ok, fail) => server.once('error', fail).listen(0, '127.0.0.1', ok));
  t.after(() => new Promise(ok => server.close(ok)));
  return `http://127.0.0.1:${server.address().port}/`;
}

async function launch() {
  if (process.env.CHROMIUM_EXECUTABLE) {
    return chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE, args: ['--disable-gpu'] });
  }
  const bin = require('@sparticuz/chromium').default;
  const args = bin.args.filter(arg => !/^--(?:use-gl|use-angle|enable-unsafe-swiftshader|in-process-gpu|ignore-gpu-blocklist)/.test(arg));
  return chromium.launch({ executablePath: await bin.executablePath(), args: [...args, '--disable-gpu'] });
}

function mockSupabase(context, localURL, state = {
  outage: false, aborted: [], rows: new Map(), photos: new Map(), writes: [],
  patchAttempts: [], uploads: [], otp: [], verifies: [], refreshes: [], problems: [],
}) {
  function session(id) {
    return { access_token: `access:${id}`, refresh_token: `refresh:${id}`, expires_at: Math.floor(Date.now() / 1000) + 3600, user: { id, email: emails[id] } };
  }
  const ready = context.route('**/*', async route => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin === new URL(localURL).origin) return route.continue();
    const path = url.pathname;
    const method = req.method();
    const owner = req.headers().authorization?.match(/^Bearer access:(.+)$/)?.[1];
    const send = (json, status = 200) => route.fulfill({ json, status });
    try {
      assert.ok(url.hostname.endsWith('.supabase.co'), `Unexpected external request: ${req.url()}`);
      if (state.outage) {
        state.aborted.push(`${method} ${path}`);
        return route.abort('internetdisconnected');
      }
      if (path === '/auth/v1/otp') {
        const body = req.postDataJSON();
        assert.equal(body.create_user, false);
        state.otp.push(body.email);
        return send({});
      }
      if (path === '/auth/v1/verify') {
        const { email, token } = req.postDataJSON();
        assert.equal(token, '123456');
        const id = Object.keys(emails).find(key => emails[key] === email);
        assert.ok(id);
        state.verifies.push(id);
        return send(session(id));
      }
      if (path === '/auth/v1/token') {
        assert.equal(url.searchParams.get('grant_type'), 'refresh_token');
        const id = req.postDataJSON().refresh_token?.split(':')[1];
        assert.ok(emails[id]);
        state.refreshes.push(id);
        return send(session(id));
      }
      if (path === '/rest/v1/rpc/vinoteka_grape_prefix') {
        assert.equal(method,'POST');
        assert.equal(req.headers().authorization,undefined);
        assert.deepEqual(Object.keys(req.postDataJSON()),['prefix']);
        return send([]);
      }
      assert.ok(emails[owner], `Missing or invalid auth on ${method} ${path}`);
      if (path === '/auth/v1/logout') return send({});
      if (path.startsWith('/rest/v1/rpc/vinoteka_telegram_')) {
        state.links??=new Set();
        const code='33333333-3333-4333-8333-333333333333';
        if(path.endsWith('_status'))return send(state.links.has(owner));
        if(path.endsWith('_start'))return send('44444444-4444-4444-8444-444444444444');
        if(path.endsWith('_confirm')){
          if(req.postDataJSON().p_confirmation!==code)return send(false);
          state.links.add(owner);return send(true);
        }
        assert.ok(path.endsWith('_unlink'));state.links.delete(owner);
        return route.fulfill({status:204});
      }
      if (path === '/rest/v1/vinoteka_catalog_wines') {
        if(method==='POST'){
          (state.submissions??=[]).push(req.postDataJSON());
          return send([{id:'pending-1'}],201);
        }
        assert.equal(method,'GET');
        assert.ok(url.searchParams.get('select').split(',').includes('brand'));
        return send([
          {id:'public-1',name:'Открытое красное',brand:'Марка каталога',winery:'Тестовая винодельня',country:'Италия',style:'Красное',wine_type:'Сухое'},
          {id:'public-2',name:'Открытое белое',winery:'Тестовая винодельня',country:'Франция',style:'Белое',wine_type:'Сухое'},
        ]);
      }
      if (path.startsWith('/storage/v1/object/')) {
        const filename = path.match(new RegExp(`/vinoteka-photos/${owner}/([0-9a-f-]+\\.jpg)$`, 'i'))?.[1];
        assert.ok(filename, `Cross-account or invalid Storage path: ${path}`);
        const key = `${owner}/${filename}`;
        if (method === 'POST') {
          const bytes = req.postDataBuffer();
          assert.equal(req.headers()['content-type'], 'image/jpeg');
          assert.deepEqual([...bytes.subarray(0, 3)], [255, 216, 255]);
          if (state.photos.size && state.blockAdditionalPhotos) {
            state.blockedPhotos=(state.blockedPhotos??0)+1;
            return route.abort('failed');
          }
          state.photos.set(key, bytes);
          state.uploads.push({ owner, key });
          return send({ Key: key });
        }
        assert.equal(method, 'GET');
        return state.photos.has(key) ? route.fulfill({ contentType: 'image/jpeg', body: state.photos.get(key) }) : send({}, 404);
      }
      assert.equal(path, '/rest/v1/vinoteka_journals');
      if (method === 'POST') {
        assert.equal(req.postDataJSON().owner_id, owner);
        if (!state.rows.has(owner)) state.rows.set(owner, { revision: 0, journal: { version: 1, entries: [], wineries: [], countries: [] } });
        return send({}, 201);
      }
      assert.equal(url.searchParams.get('owner_id'), `eq.${owner}`);
      const previous = state.rows.get(owner);
      if (method === 'GET') return send(previous ? [previous] : []);
      assert.equal(method, 'PATCH');
      state.patchAttempts.push(owner);
      if(state.rejectJournalWrite)return send({code:'42501',message:'private server details'},403);
      const row = req.postDataJSON();
      if (url.searchParams.get('revision') !== `eq.${previous?.revision}`) return send([]);
      assert.equal(row.revision, previous.revision + 1);
      state.rows.set(owner, row);
      state.writes.push({ owner, row });
      return send([row]);
    } catch (error) {
      state.problems.push(error);
      return send({ message: error.message }, 500);
    }
  });
  return { state, ready };
}

const card = (page, name) => page.getByRole('button', { name, exact: true });
async function signIn(page, id) {

  await page.locator('#account').click();
  await page.getByLabel('Почта аккаунта').fill(emails[id]);
  await page.getByRole('button', { name: 'Получить код' }).click();
  await page.getByLabel('Код из письма').fill('123456');
  await page.getByRole('button', { name: 'Войти по коду' }).click();
  await page.locator('#accountDialog').waitFor({ state: 'hidden' }).catch(async e=>{throw Error(`${e.message}\nAccount status: ${await page.locator('#accountStatus').textContent()}`,{cause:e});});
  await assertSignedIn(page, id);
}

async function assertSignedIn(page, id) {
  await page.getByRole('button', { name: 'Аккаунт', exact: true }).waitFor();
  await page.locator('#account').click();
  assert.equal(await page.locator('#accountEmail').textContent(), emails[id]);
  await page.locator('#closeAccount').click();
}

function field(page, name) {
  return page.locator(name === 'country' ? '#wineCountry' : `${form} [name=${name}]`);
}

async function fillCard(page, values, image) {
  for (const [name, value] of Object.entries(values)) {
    if (['country', 'status', 'style'].includes(name)) await field(page, name).selectOption(value);
    else await field(page, name).fill(value);
  }
  if(image)await page.locator('#winePhoto').setInputFiles(resolve(root, image));
  assert.equal(await page.locator(form).evaluate(el => el.checkValidity()), true, 'Test fixture should be valid');
}

async function openEdit(page, name) {
  await card(page, name).click();
  await page.locator('#editDetail').click();
  await page.locator('#editor').waitFor();
}

async function submit(page, name, phase) {
  await page.locator(form).getByRole('button', { name: 'Сохранить' }).click();
  await page.waitForFunction(() => !document.querySelector('#editor').open || document.querySelector('#formError').textContent.trim());
  const open = await page.locator('#editor').evaluate(el => el.open);
  assert.equal(open, false, `${phase}: Save must close the editor and show the locally saved card; editor error: ${await page.locator('#formError').textContent()}`);
  await card(page, name).waitFor();
}

async function imageSize(page, name) {
  await page.getByRole('button', { name: `Увеличить фото: ${name}` }).click();
  await page.waitForFunction(() => document.querySelector('#largePhoto').naturalWidth > 0);
  const size = await page.locator('#largePhoto').evaluate(img => [img.naturalWidth, img.naturalHeight]);
  await page.locator('#closePhoto').click();
  return size;
}

async function assertFormValues(page, expected) {
  await openEdit(page, expected.name);
  for (const [name, value] of Object.entries(expected)) {
    assert.equal(await field(page, name).inputValue(), value, `Reloaded editor field: ${name}`);
  }
  await page.locator('#closeEditor').click();
  if (await page.locator('#wineDetail').isVisible()) await page.locator('#closeDetail').click();
}

async function until(predicate, message) {
  const deadline = Date.now() + 7000;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await delay(50);
  }
  assert.ok(predicate(), message);
}

const galleryInput = page => page.locator('#winePhoto');
const photoTiles = page => page.locator('#winePhotoPreviews .editor-photo-item');
const makePrimary = (page,index) => photoTiles(page).nth(index).getByRole('button',{name:'Сделать основным'}).click();
const removePhoto = (page,index) => photoTiles(page).nth(index).getByRole('button',{name:'Удалить фото'}).click();
async function gallerySizes(page,name,count) {
  await card(page,name).click();
  await page.waitForFunction(count=>[...document.querySelectorAll('#detailBody .guide-bottle')].filter(img=>img.naturalWidth).length===count,count);
  const sizes=await page.locator('#detailBody .guide-bottle').evaluateAll(imgs=>imgs.map(img=>img.naturalWidth));
  await page.locator('#closeDetail').click();
  return sizes;
}

test('grape suggestions are optional, preserve blends and allow saving unknown text offline', {timeout:30000}, async t=>{
  const url=await startServer(t),browser=await launch();t.after(()=>browser.close());
  const context=await browser.newContext({viewport:{width:390,height:844},serviceWorkers:'block'});
  let outage=false;const lookups=[];
  await context.route('**/*',route=>{
    const req=route.request(),target=new URL(req.url());
    if(target.origin===new URL(url).origin)return route.continue();
    if(!target.hostname.endsWith('.supabase.co')||target.pathname!=='/rest/v1/rpc/vinoteka_grape_prefix')return route.abort();
    const {prefix}=req.postDataJSON();lookups.push(prefix);
    if(outage)return route.abort('internetdisconnected');
    return route.fulfill({json:['мер','mer'].includes(prefix.toLowerCase())?[{name:'Мерло'}]:[]});
  });
  const page=await context.newPage();page.setDefaultTimeout(5000);
  await page.goto(url);await page.locator('#add').click();
  const grape=field(page,'grape'),option=page.locator('#journalGrapeOptions').getByRole('button',{name:'Мерло'});
  await grape.fill('мер');await option.waitFor();assert.equal(await grape.inputValue(),'мер');
  await grape.fill('Шардоне, Mer');await option.waitFor();assert.equal(await grape.inputValue(),'Шардоне, Mer');
  await option.click();assert.equal(await grape.inputValue(),'Шардоне, Мерло');
  await grape.fill('Редкий сорт');await until(()=>lookups.includes('Редкий сорт'),'no-match lookup reached the server');
  assert.equal(await option.count(),0);
  outage=true;await context.setOffline(true);
  const name='Офлайн купаж',manual='Мерло, Свой сорт';
  await field(page,'name').fill(name);await grape.fill(manual);
  await until(()=>lookups.includes('Свой сорт'),'attempted offline lookup');
  await submit(page,name,'grape lookup offline');
  await assertFormValues(page,{name,grape:manual});
});

test('wine-card summary skips blanks and wraps in both densities on a narrow iPhone', {timeout:30000}, async t=>{
  const url=await startServer(t),browser=await launch();t.after(()=>browser.close());
  const page=await browser.newPage({...devices['iPhone SE'],serviceWorkers:'block'});
  page.setDefaultTimeout(5000);
  const region='Долина Дона',year='2019',grape='Красностоп Золотовский';
  const longGrape='Красностоп'.repeat(10);
  const cases=[
    [{region,year,grape},'Долина Дона · 2019 · Красностоп Золотовский'],
    [{year,grape},'2019 · Красностоп Золотовский'],
    [{region,grape},'Долина Дона · Красностоп Золотовский'],
    [{region,year},'Долина Дона · 2019'],
    [{region},region], [{year},year], [{grape},grape], [{region:' ',year:' ',grape:' '},null],
    [{region,year,grape:longGrape},`${region} · ${year} · ${longGrape}`],
  ];
  const entries=cases.map(([fields],i)=>({id:String(i),name:`Образец ${i}`,status:i===8?'wish':'tasted',...fields}));
  const journal=JSON.stringify({version:1,entries});
  await page.addInitScript(journal=>{
    if(!localStorage.getItem('vinoteka-2027-v1'))localStorage.setItem('vinoteka-2027-v1',journal);
  },journal);
  await page.goto(url);
  const summary=i=>page.locator('#list .entry').filter({has:card(page,`Образец ${i}`)}).locator('.wine-card-summary');
  for(const [i,[,expected]] of cases.slice(0,8).entries()){
    if(expected===null)assert.equal(await summary(i).count(),0,'no summary block for blank fields');
    else assert.deepEqual(await summary(i).allTextContents(),[expected]);
  }
  assert.equal(await page.locator('#list .specs').getByText('Регион',{exact:true}).count(),0,'region is not duplicated');
  await page.locator('#filters summary').click();
  await page.locator('#filterForm [name=region]').fill(region);
  assert.equal(await page.locator('#list .entry').count(),4,'the region filter still works');
  await page.locator('#filterForm [name=region]').clear();
  await page.locator('#filters summary').click();
  await assertFormValues(page,{name:'Образец 0',region,year,grape});
  await page.locator('[data-tab=wish]').click();
  assert.equal(await summary(8).textContent(),cases[8][1]);
  for(const size of ['s','m']){
    await page.locator(`[data-size=${size}]`).click();
    const layout=await summary(8).evaluate(el=>{
      const range=document.createRange(),root=document.documentElement;
      range.selectNodeContents(el);
      return {lineCount:range.getClientRects().length,viewport:root.clientWidth,documentWidth:root.scrollWidth,summaryWidth:el.clientWidth,summaryContent:el.scrollWidth};
    });
    assert.ok(layout.lineCount>1,`${size}: long summary wraps`);
    assert.equal(layout.summaryContent,layout.summaryWidth,`${size}: no overflow within the summary`);
    assert.equal(layout.documentWidth,layout.viewport,`${size}: no horizontal page scroll`);
  }
  assert.equal(await page.evaluate(()=>localStorage.getItem('vinoteka-2027-v1')),journal);
});

const profileLabel='Дегустационный профиль';
const profileTags=['чёрные ягоды','средняя кислотность','плотные танины'];
const detailSection=(page,label)=>page.locator('#detailBody section').filter({has:page.getByRole('heading',{name:label,exact:true})});

test('a tasting profile is optional, uses distinct short tags, and keeps legacy notes', {timeout:30000}, async t=>{
  const url=await startServer(t),browser=await launch();t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:320,height:680},isMobile:true,hasTouch:true});page.setDefaultTimeout(5000);
  const name='Запись с заметками',guideTasting='Старая заметка гида',notes='Моё впечатление';
  await page.goto(url);await page.waitForFunction(()=>navigator.serviceWorker.controller!==null);
  await page.evaluate(wine=>localStorage.setItem('vinoteka-2027-v1',JSON.stringify({version:1,entries:[wine]})),
    {id:'legacy',status:'tasted',name,guideTasting,notes});
  await page.reload();await card(page,name).click();
  assert.equal(await detailSection(page,profileLabel).count(),0);
  await detailSection(page,'Дегустация').getByText(guideTasting,{exact:true}).waitFor();
  await page.locator('#editDetail').click();
  assert.equal(await field(page,'tastingTags').inputValue(),'');
  await field(page,'tastingTags').fill('чёрные ягоды, ЧЁРНЫЕ ЯГОДЫ');
  await page.locator(form).getByRole('button',{name:'Сохранить'}).click();
  await page.locator('#formError').getByText(/от 3 до 5/).waitFor();
  await field(page,'tastingTags').fill('  чёрные  ягоды, ЧЁРНЫЕ ЯГОДЫ,,\nсредняя кислотность, плотные танины');
  await submit(page,name,'Save normalized profile');
  await page.context().setOffline(true);await page.reload();await card(page,name).click();
  const section=detailSection(page,profileLabel);
  assert.deepEqual(await section.locator('li').allTextContents(),profileTags);
  await assertTagsWrap(section);
  await detailSection(page,'Дегустация').getByText(guideTasting,{exact:true}).waitFor();
  await detailSection(page,'Моё мнение').getByText(notes,{exact:true}).waitFor();
  await page.locator('#editDetail').click();
  assert.equal(await field(page,'tastingTags').inputValue(),profileTags.join(', '));
  await field(page,'tastingTags').fill('');await submit(page,name,'Clear profile');
  await page.reload();await card(page,name).click();
  assert.equal(await section.count(),0);
  await detailSection(page,'Дегустация').getByText(guideTasting,{exact:true}).waitFor();
  assert.equal(await page.evaluate(()=>Object.hasOwn(JSON.parse(localStorage.getItem('vinoteka-2027-v1')).entries[0],'tastingTags')),false);
});

async function assertTagsWrap(section) {
  assert.equal(await section.evaluate(el=>{
    const list=el.querySelector('ul'),tags=[...list.children],dialog=el.closest('dialog');
    return new Set(tags.map(tag=>tag.offsetTop)).size>1&&list.scrollWidth<=list.clientWidth&&dialog.scrollWidth<=dialog.clientWidth;
  }),true,'Tags wrap into rows without horizontal overflow');
}

test('brand stands out without replacing the legacy manufacturer, including after reload', {timeout:30000}, async t=>{
  const url=await startServer(t),browser=await launch();t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:390,height:844},serviceWorkers:'block'});page.setDefaultTimeout(5000);
  const name='Цвайгельт',winery='ООО «Кубань-Вино»',brand='CHATEAU TAMAGNE';
  await page.goto(url);
  await page.evaluate(({name,winery})=>localStorage.setItem('vinoteka-2027-v1',JSON.stringify({version:1,entries:[{id:'legacy',name,status:'tasted',winery,tastedAt:'2026-03-19T13:14:15Z'}]})),{name,winery});
  await page.reload();await openEdit(page,name);
  assert.equal(await page.locator('#wineForm').getByLabel('Бренд',{exact:true}).inputValue(),'');
  assert.equal(await page.locator('#wineForm').getByLabel('Производитель',{exact:true}).inputValue(),winery);
  await field(page,'brand').fill(brand);await submit(page,name,'Set brand only');
  await page.reload();
  const assertIdentity=async panel=>{
    const prominent=panel.getByText(brand,{exact:true}),maker=panel.getByText(winery,{exact:true});
    const font=locator=>locator.evaluate(el=>Number.parseFloat(getComputedStyle(el).fontSize));
    assert.ok(await font(prominent)>await font(maker));
  };
  await assertIdentity(page.locator('#list'));await card(page,name).click();await assertIdentity(page.locator('#detailBody'));
  await page.locator('#editDetail').click();
  await field(page,'winery').fill('');await submit(page,name,'Clear manufacturer only');
  await page.reload();await assertFormValues(page,{name,brand,winery:''});
});

test('a queued edit saved without a brand still replays on the new client', {timeout:30000}, async t=>{
  const url=await startServer(t),browser=await launch();t.after(()=>browser.close());
  const context=await browser.newContext({serviceWorkers:'block'}),{state,ready}=mockSupabase(context,url);await ready;
  const legacy={id:'legacy',name:'Старая карточка',status:'tasted',winery:'Кубань'};
  state.rows.set(A,{revision:1,journal:{version:1,entries:[legacy],wineries:[],countries:[]}});
  const page=await context.newPage();page.setDefaultTimeout(5000);await page.goto(url);await signIn(page,A);
  await page.evaluate(async ({owner,legacy})=>{
    const base=clean(legacy);delete base.brand;
    await outbox.stage(owner,base,{...base,notes:'Правка из старой очереди'},new Map(),'pre-brand-operation');
  },{owner:A,legacy});
  await page.reload();
  await until(()=>state.writes.length===1,'The old edit syncs without conflicting with the same server base');
  const [wine]=state.rows.get(A).journal.entries;
  assert.equal(wine.winery,legacy.winery);assert.equal(wine.notes,'Правка из старой очереди');assert.ok(!Object.hasOwn(wine,'brand'));
});

test('local legacy photo remains primary, with up to three editable photos', {timeout:30000}, async t=>{
  const url=await startServer(t),browser=await launch();t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:390,height:844}});page.setDefaultTimeout(5000);
  await page.goto(url);await page.waitForFunction(()=>navigator.serviceWorker.controller!==null);
  await page.evaluate(async()=>{
    const blob=await (await fetch('./apple.png')).blob();
    localStorage.setItem('vinoteka-2027-v1',JSON.stringify({version:1,entries:[{id:'legacy',name:'Старая этикетка',status:'tasted'}]}));
    await new Promise((ok,fail)=>{const req=indexedDB.open('vinoteka-photos',1);req.onupgradeneeded=()=>req.result.createObjectStore('photos');req.onsuccess=()=>{const tx=req.result.transaction('photos','readwrite');tx.objectStore('photos').put(blob,'legacy');tx.oncomplete=()=>{req.result.close();ok();};tx.onabort=fail;};req.onerror=fail;});
  });
  const name='Старая этикетка';
  await page.reload();await openEdit(page,name);
  await photoTiles(page).first().waitFor();
  assert.equal(await photoTiles(page).first().getByText('Основное',{exact:true}).count(),1);
  await galleryInput(page).setInputFiles(['icon-192.png','icon-512.png','apple.png'].map(file=>resolve(root,file)));
  assert.equal(await photoTiles(page).count(),3);
  assert.equal(await page.locator('#chooseWinePhoto').isDisabled(),true);
  await makePrimary(page,2);await submit(page,name,'Set primary');
  assert.equal((await imageSize(page,name))[0],512);
  assert.deepEqual(await gallerySizes(page,name,3),[512,180,192]);
  await openEdit(page,name);await removePhoto(page,1);await removePhoto(page,0);
  await submit(page,name,'Remove non-primary then primary');
  await page.context().setOffline(true);await page.reload();
  assert.equal((await imageSize(page,name))[0],192);
  assert.deepEqual(await gallerySizes(page,name,1),[192]);
  await openEdit(page,name);await removePhoto(page,0);await submit(page,name,'Remove last');
  await page.reload();await card(page,name).waitFor();
  assert.equal(await page.locator('#list .bottle').innerText(),'Нет фото');
  assert.deepEqual(await gallerySizes(page,name,0),[]);
});

test('JSON import without photo files leaves all three photo slots available', {timeout:20000}, async t=>{
  const url=await startServer(t),browser=await launch();t.after(()=>browser.close());
  const page=await browser.newPage();page.setDefaultTimeout(5000);await page.goto(url);
  const name='Запись из копии', photoIds=[A,B,'33333333-3333-4333-8333-333333333333'];
  await page.locator('#backup').click();
  await page.locator('#importFile').setInputFiles({name:'backup.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify({version:1,entries:[{id:'backup-wine',name,status:'tasted',photoIds,photoId:A,tastingTags:profileTags}]}))});
  await page.locator('#backupStatus').getByText(/Добавлено вин: 1/).waitFor();await page.locator('#closeBackup').click();
  await openEdit(page,name);
  assert.equal(await photoTiles(page).count(),0);
  assert.equal(await page.locator('#chooseWinePhoto').isEnabled(),true);
  assert.equal(await field(page,'tastingTags').inputValue(),profileTags.join(', '));
  await page.locator('#closeEditor').click();await page.locator('#backup').click();
  const downloaded=page.waitForEvent('download');await page.locator('#export').click();
  const copy=JSON.parse(await readFile(await (await downloaded).path(),'utf8'));
  assert.deepEqual(copy.entries[0].tastingTags,profileTags);
});

test('ordered account gallery survives a failed local transaction and a partial upload', {timeout:45000}, async t=>{
  const url=await startServer(t),browser=await launch();t.after(()=>browser.close());
  const context=await browser.newContext({viewport:{width:390,height:844}}),{state,ready}=mockSupabase(context,url);await ready;
  const page=await context.newPage();page.setDefaultTimeout(5000);
  await page.goto(url);await page.waitForFunction(()=>navigator.serviceWorker.controller!==null);await signIn(page,A);
  const name='Офлайн галерея';
  state.outage=true;await page.locator('#add').click();await field(page,'name').fill(name);
  await galleryInput(page).setInputFiles(['apple.png','icon-192.png','icon-512.png'].map(file=>resolve(root,file)));
  await makePrimary(page,2);
  await page.evaluate(()=>{
    const put=IDBObjectStore.prototype.put;let attempts=0;
    IDBObjectStore.prototype.put=function(...args){
      if(this.name==='photos'&&++attempts===2){IDBObjectStore.prototype.put=put;throw new DOMException('Injected quota failure','QuotaExceededError');}
      return put.apply(this,args);
    };
  });
  await page.locator(form).getByRole('button',{name:'Сохранить'}).click();
  await page.locator('#formError').getByText(/Не удалось сохранить карточку/).waitFor();
  const disk=await page.evaluate(async owner=>{
    const db=await new Promise((ok,fail)=>{const req=indexedDB.open('vinoteka-cloud-outbox');req.onsuccess=()=>ok(req.result);req.onerror=fail;});
    const tx=db.transaction(['accounts','photos']);const account=tx.objectStore('accounts').get(owner),photos=tx.objectStore('photos').count();
    return new Promise((ok,fail)=>{tx.oncomplete=()=>{db.close();ok([account.result.ops.length,photos.result]);};tx.onabort=fail;});
  },A);
  assert.deepEqual(disk,[0,0],'Failed staging of the second photo rolls back both the queue and the first blob');
  await submit(page,name,'Retry local transaction');
  await context.setOffline(true);await page.reload();
  assert.deepEqual(await gallerySizes(page,name,3),[512,180,192]);
  await openEdit(page,name);await removePhoto(page,1);await makePrimary(page,1);await submit(page,name,'Edit pending gallery offline');
  assert.deepEqual(await gallerySizes(page,name,2),[192,512]);
  state.outage=false;state.blockAdditionalPhotos=true;await context.setOffline(false);
  await until(()=>state.blockedPhotos,'A later upload failed after one photo reached Storage');
  assert.equal(state.photos.size,1);
  assert.deepEqual(state.patchAttempts,[],'Do not send journal written against an incomplete gallery');
  state.blockAdditionalPhotos=false;
  await page.reload();
  await until(()=>state.writes.length===1,'Refresh should retry and confirm one journal write');
  const [entry]=state.rows.get(A).journal.entries;
  assert.equal(entry.photoIds.length,2);assert.equal(entry.photoId,entry.photoIds[0]);
  assert.deepEqual([...state.photos.keys()].sort(),entry.photoIds.map(id=>`${A}/${id}.jpg`).sort());
  assert.deepEqual(state.patchAttempts,[A]);
  const remoteContext=await browser.newContext();await mockSupabase(remoteContext,url,state).ready;
  const remote=await remoteContext.newPage();remote.setDefaultTimeout(5000);await remote.goto(url);await signIn(remote,A);
  assert.equal((await imageSize(remote,name))[0],192);
  assert.deepEqual(await gallerySizes(remote,name,2),[192,512]);
  await openEdit(remote,name);await removePhoto(remote,0);await removePhoto(remote,0);
  await submit(remote,name,'Remove all synced photos');
  await until(()=>state.writes.length===2,'Removal syncs without another upload');
  const [withoutPhotos]=state.rows.get(A).journal.entries;
  assert.deepEqual(withoutPhotos.photoIds,[]);assert.equal(withoutPhotos.photoId,'');
  assert.equal(await remote.locator('#list .bottle').innerText(),'Нет фото');
  assert.deepEqual(state.problems,[]);
});

test('manual sync reports a rejected write without losing the recommendation', {timeout:30000},async t=>{
  const url=await startServer(t),browser=await launch();t.after(()=>browser.close());
  const context=await browser.newContext(),page=await context.newPage();page.setDefaultTimeout(5000);
  const {state,ready}=mockSupabase(context,url);await ready;await page.goto(url);await signIn(page,A);
  state.rejectJournalWrite=true;
  const name='Запись осталась на устройстве';await page.locator('#add').click();
  await fillCard(page,{name,status:'wish'});await submit(page,name,'save locally');
  await page.locator('#account').click();await page.locator('#syncJournal').click();
  await page.locator('#accountStatus').getByText(/Запись дневника: HTTP 403 \/ 42501/).waitFor();
  assert.doesNotMatch(await page.locator('#accountStatus').innerText(),/private server details/);
  assert.equal(state.writes.length,0);
  state.rejectJournalWrite=false;await page.locator('#syncJournal').click();
  await page.locator('#accountStatus').getByText('Дневник синхронизирован.').waitFor();
  assert.ok(state.rows.get(A).journal.entries.some(entry=>entry.name===name));
});

if (process.env.VINOTEKA_PREVIOUS_ROOT) test('an open v23 PWA upgrades without deleting an existing local wine', {timeout: 30000}, async t=>{
  let current=process.env.VINOTEKA_PREVIOUS_ROOT;
  const url=await startServer(t,()=>current),browser=await launch();
  t.after(()=>browser.close());
  const context=await browser.newContext(),page=await context.newPage();
  page.setDefaultTimeout(5000);
  await page.goto(url);
  await page.waitForFunction(()=>navigator.serviceWorker.controller!==null);
  assert.match(await page.locator('footer').innerText(),/v23/);
  await page.locator('#add').click();
  await fillCard(page,{name:'Вино до обновления',guideTasting:'Старая заметка'},'apple.png');
  await submit(page,'Вино до обновления','old local wine');
  current=root;
  await page.evaluate(async()=>{
    const changed=new Promise(resolve=>navigator.serviceWorker.addEventListener('controllerchange',resolve,{once:true}));
    await (await navigator.serviceWorker.getRegistration()).update();
    await changed;
  });
  await context.setOffline(true);
  await page.reload();
  assert.match(await page.locator('footer').innerText(),/v24/);
  assert.deepEqual(await page.locator('nav [data-tab]').allTextContents(),['Мои вина','Рекомендации','Винодельни','Каталог']);
  await card(page,'Вино до обновления').waitFor();
  await imageSize(page,'Вино до обновления');
  await assertFormValues(page,{name:'Вино до обновления',guideTasting:'Старая заметка',tastingTags:''});
});

test('Telegram pairing UI opens the dedicated bot, confirms and unlinks', {timeout:30000}, async t=>{
  const url=await startServer(t),browser=await launch();t.after(()=>browser.close());
  const context=await browser.newContext(),{state,ready}=mockSupabase(context,url);await ready;
  const page=await context.newPage();page.setDefaultTimeout(5000);
  await page.goto(url);await signIn(page,A);
  await page.locator('#account').click();await page.locator('#telegramPairing summary').click();
  await page.getByText('Telegram не привязан.',{exact:true}).waitFor();
  await page.locator('#telegramPairStart').click();
  await page.locator('#telegramPairLink').waitFor();
  assert.equal(await page.locator('#telegramPairLink').getAttribute('href'),'https://t.me/Vinoteka_byDK_bot?start=44444444-4444-4444-8444-444444444444');
  await page.locator('#telegramPairCode').fill('33333333-3333-4333-8333-333333333333');
  await page.locator('#telegramPairSave').click();await page.getByText('Telegram привязан.',{exact:true}).waitFor();
  assert.deepEqual([...state.links],[A]);
  page.once('dialog',d=>d.accept());await page.locator('#telegramPairUnlink').click();
  await page.getByText('Telegram не привязан.',{exact:true}).waitFor();
  assert.equal(state.links.size,0);assert.deepEqual(state.problems,[]);
});

for (const mode of ['create', 'edit']) {
  test(`signed-in offline ${mode} survives reload and syncs once without leaking accounts`, { timeout: 45000 }, async t => {
    const formValues={...allFields,tastingTags:profileTags.join(', ')};
    const url = await startServer(t);
    const browser = await launch();
    t.after(() => browser.close());
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const { state, ready } = mockSupabase(context, url);
    await ready;
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    const pageErrors = [];
    page.on('pageerror', error => pageErrors.push(error));
    await page.goto(url);
    await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
    const previousId=mode==='edit'?'33333333-3333-4333-8333-333333333333':undefined;
    if(previousId){
      const photoId='44444444-4444-4444-8444-444444444444';
      state.rows.set(A,{revision:1,journal:{version:1,entries:[{id:previousId,status:'tasted',name:'Исходная запись',photoId}],wineries:[],countries:[]}});
      state.photos.set(`${A}/${photoId}.jpg`,await readFile(resolve(root,'apple.png')));
    }
    await signIn(page, A);
    if (mode === 'edit') {
      assert.equal((await imageSize(page,'Исходная запись'))[0],180,'Legacy server photo is the primary photo');
      await openEdit(page, 'Исходная запись');
    } else {
      await page.locator('#add').click();
    }
    const image = mode === 'edit' ? 'icon-192.png' : 'apple.png';
    const imageBytes = await readFile(resolve(root, image));
    const size = [imageBytes.readUInt32BE(16), imageBytes.readUInt32BE(20)];
    const writeCount = state.writes.length;
    const attemptCount = state.patchAttempts.length;
    const uploadCount = state.uploads.length;
    await fillCard(page, formValues, image);
    if(mode==='edit')await makePrimary(page,1);
    state.outage = true;
    await submit(page, allFields.name, `Supabase aborted during offline ${mode}`);
    assert.equal(state.writes.length, writeCount, 'Cloud did not accept the offline journal save');
    assert.equal(state.uploads.length, uploadCount, 'Cloud did not accept the offline image');
    assert.deepEqual(await imageSize(page, allFields.name), size, 'Local image is usable without Storage');

    await context.setOffline(true);
    await page.reload();
    assert.equal(await page.evaluate(() => navigator.onLine), false);
    await assertSignedIn(page, A);
    await card(page, allFields.name).waitFor();
    assert.deepEqual(await page.locator('nav [data-tab]').allTextContents(),['Мои вина','Рекомендации','Винодельни','Каталог']);
    await page.locator('#filters summary').click();
    await page.locator('#filterForm [name=name]').fill('Не совпадает');
    await card(page, allFields.name).waitFor({state:'hidden'});
    await page.locator('#filterForm [name=name]').fill('');
    await page.locator('nav [data-tab=wish]').click();await page.locator('#list').waitFor();
    await page.locator('nav [data-tab=wineries]').click();await page.locator('#winerySearch').waitFor();
    await page.locator('nav [data-tab=tasted]').click();await card(page, allFields.name).waitFor();
    assert.deepEqual(await imageSize(page, allFields.name), size, 'Selected photo survives real offline PWA reload');
    await assertFormValues(page, formValues);
    assert.deepEqual(state.otp, [emails[A]], 'Offline reload did not request another code');
    assert.deepEqual(state.verifies, [A], 'Offline reload did not repeat OTP verification');
    assert.equal(state.writes.length, writeCount);

    state.outage = false;
    await context.setOffline(false);
    await until(() => state.writes.length > writeCount, 'Browser online event should retry pending save without another click');
    const [{ row }] = state.writes.slice(writeCount);
    assert.equal(row.journal.entries.length, 1, 'Sync must not duplicate the wine');
    const [saved] = row.journal.entries;
    if (previousId) assert.equal(saved.id, previousId, 'Edit must retain the original card ID');
    for (const [name, value] of Object.entries(allFields)) assert.equal(saved[name], value, `Synced field: ${name}`);
    assert.deepEqual(saved.tastingTags,profileTags);
    assert.ok(state.photos.has(`${A}/${saved.photoId}.jpg`), 'Synced journal references an uploaded photo owned by A');
    if(previousId)assert.equal(saved.photoIds[1],'44444444-4444-4444-8444-444444444444','Editing preserves the legacy account photo');

    // Another device without this browser profile must see the remote row and photo.
    const remoteContext = await browser.newContext();
    await mockSupabase(remoteContext, url, state).ready;
    const remote = await remoteContext.newPage();
    remote.setDefaultTimeout(5000);
    await remote.goto(url);
    await signIn(remote, A);
    assert.deepEqual(await imageSize(remote, allFields.name), size, 'Remote device receives the correct image');
    await assertFormValues(remote,formValues);
    await remote.locator('nav [data-tab=catalog]').click();
    await remote.locator('#sharedList').getByRole('heading',{name:/Открытое белое/}).waitFor();
    await remote.locator('#sharedFilters [name=query]').fill('марка каталога');
    await remote.locator('#sharedList').getByRole('heading',{name:/Открытое белое/}).waitFor({state:'hidden'});
    await remote.locator('#sharedList').getByRole('heading',{name:/Открытое красное/}).waitFor();
    await remote.locator('#sharedList').getByText('Марка каталога',{exact:true}).waitFor();
    if(mode==='create'){
      await remote.getByRole('button',{name:'Предложить вино в каталог'}).click();
      await remote.locator('#shareWineChoice').selectOption(saved.id);
      await remote.locator('#sendSharedWine').click();
      await remote.locator('#shareWineDialog').waitFor({state:'hidden'});
      assert.deepEqual(state.submissions,[{
        publication_state:'pending',name:allFields.name,brand:allFields.brand,winery:allFields.winery,country:allFields.country,
        region:allFields.region,vintage:allFields.year,style:allFields.style,wine_type:allFields.wineType,grape:allFields.grape,
        guide:allFields.guide,guide_score:Number(allFields.score),guide_source:allFields.source,
      }]);
    }

    // Reopen in the same profile as B: do not expose A's cached journal or image.
    await page.locator('#account').click();
    await page.locator('#signOut').click();
    await page.locator('#accountDialog').waitFor({ state: 'hidden' }).catch(async e=>{throw Error(`${e.message}\nAccount status: ${await page.locator('#accountStatus').textContent()}`,{cause:e});});
    assert.equal(await card(page, allFields.name).count(), 0, 'No signed-in card in the signed-out journal');
    await signIn(page, B);
    assert.equal(await card(page, allFields.name).count(), 0);
    assert.equal(await page.getByRole('button', { name: `Увеличить фото: ${allFields.name}` }).count(), 0);
    assert.deepEqual(state.rows.get(B).journal.entries, []);
    assert.deepEqual(state.patchAttempts.slice(attemptCount), [A], 'No duplicate journal PATCH after reconnect');
    assert.deepEqual(state.writes.slice(writeCount).map(write => write.owner), [A], 'Only one successful journal retry');
    assert.deepEqual(state.uploads.slice(uploadCount).map(upload => upload.owner), [A], 'Only one successful photo retry');
    assert.deepEqual(state.problems.concat(pageErrors), [], 'No unexpected network or browser errors');
  });
}
