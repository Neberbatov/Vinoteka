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
const { chromium } = require('playwright-core');

const root = resolve(process.env.VINOTEKA_ROOT || resolve(__dirname, '..'));
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const emails = { [A]: 'first@example.test', [B]: 'second@example.test' };
const form = '#wineForm';
const allFields = {
  name: 'Офлайн Резерв', status: 'tasted', country: 'Италия', year: '2021',
  style: 'Красное', region: 'Пьемонт', grape: 'Неббиоло', winery: 'Тестовая винодельня',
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
      if (path === '/rest/v1/vinoteka_catalog_wines') return send([
        {id:'public-1',name:'Открытое красное',winery:'Тестовая винодельня',country:'Италия',style:'Красное',wine_type:'Сухое'},
        {id:'public-2',name:'Открытое белое',winery:'Тестовая винодельня',country:'Франция',style:'Белое',wine_type:'Сухое'},
      ]);
      if (path.startsWith('/storage/v1/object/')) {
        const filename = path.match(new RegExp(`/vinoteka-photos/${owner}/([0-9a-f-]+\\.jpg)$`, 'i'))?.[1];
        assert.ok(filename, `Cross-account or invalid Storage path: ${path}`);
        const key = `${owner}/${filename}`;
        if (method === 'POST') {
          const bytes = req.postDataBuffer();
          assert.equal(req.headers()['content-type'], 'image/jpeg');
          assert.deepEqual([...bytes.subarray(0, 3)], [255, 216, 255]);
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
  await page.locator('#winePhoto').setInputFiles(resolve(root, image));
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

if (process.env.VINOTEKA_PREVIOUS_ROOT) test('an open v16 PWA upgrades without deleting an existing local wine', {timeout: 30000}, async t=>{
  let current=process.env.VINOTEKA_PREVIOUS_ROOT;
  const url=await startServer(t,()=>current),browser=await launch();
  t.after(()=>browser.close());
  const context=await browser.newContext(),page=await context.newPage();
  page.setDefaultTimeout(5000);
  await page.goto(url);
  await page.waitForFunction(()=>navigator.serviceWorker.controller!==null);
  assert.match(await page.locator('footer').innerText(),/v16/);
  await page.locator('#add').click();
  await fillCard(page,{name:'Вино до обновления'},'apple.png');
  await submit(page,'Вино до обновления','old local wine');
  current=root;
  await page.evaluate(async()=>{
    const changed=new Promise(resolve=>navigator.serviceWorker.addEventListener('controllerchange',resolve,{once:true}));
    await (await navigator.serviceWorker.getRegistration()).update();
    await changed;
  });
  await context.setOffline(true);
  await page.reload();
  assert.match(await page.locator('footer').innerText(),/v17/);
  assert.deepEqual(await page.locator('nav [data-tab]').allTextContents(),['Мои вина','Рекомендации','Винодельни','Каталог']);
  await card(page,'Вино до обновления').waitFor();
  await imageSize(page,'Вино до обновления');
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
    await signIn(page, A);
    let previousId;
    if (mode === 'edit') {
      await page.locator('#add').click();
      await fillCard(page, { name: 'Исходная запись' }, 'apple.png');
      await submit(page, 'Исходная запись', 'online prerequisite');
      await until(() => state.rows.get(A)?.journal.entries.length === 1, 'Online prerequisite must reach the server');
      [{ id: previousId }] = state.rows.get(A).journal.entries;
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
    await fillCard(page, allFields, image);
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
    await assertFormValues(page, allFields);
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
    assert.ok(state.photos.has(`${A}/${saved.photoId}.jpg`), 'Synced journal references an uploaded photo owned by A');

    // Another device without this browser profile must see the remote row and photo.
    const remoteContext = await browser.newContext();
    await mockSupabase(remoteContext, url, state).ready;
    const remote = await remoteContext.newPage();
    remote.setDefaultTimeout(5000);
    await remote.goto(url);
    await signIn(remote, A);
    assert.deepEqual(await imageSize(remote, allFields.name), size, 'Remote device receives the correct image');
    await remote.locator('nav [data-tab=catalog]').click();
    await remote.locator('#sharedList').getByRole('heading',{name:/Открытое белое/}).waitFor();
    await remote.locator('#sharedFilters [name=query]').fill('красное');
    await remote.locator('#sharedList').getByRole('heading',{name:/Открытое белое/}).waitFor({state:'hidden'});
    await remote.locator('#sharedList').getByRole('heading',{name:/Открытое красное/}).waitFor();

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
