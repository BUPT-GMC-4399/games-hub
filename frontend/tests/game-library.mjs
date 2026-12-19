// From frontend/: npm run build && npm run test:library
// Optional build path: npm run test:library -- ../targets/frontend
// Requires installed Edge on Windows, Chromium elsewhere, or PLAYWRIGHT_CHANNEL=chrome.
// All requests are intercepted. The game runs in the production opaque iframe.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';

const dist = pathToFileURL(resolve(process.argv[2] || 'dist') + '/');
const channel = process.env.PLAYWRIGHT_CHANNEL || (process.platform === 'win32' ? 'msedge' : undefined);
const origin = 'https://player.test';
const user = { id: 'player-a', username: 'a', display_name: '甲', avatar_hue: 210 };
const item = {
  id: 'fixture', slug: 'fixture', title: '游戏甲', kind: 'zip_bundle', status: 'published',
  play_url: '/play-files/test/index.html', tags: [], like_count: 0, play_count: 0, file_size_bytes: 100,
  created_at: new Date().toISOString(), updated_at: new Date().toISOString(), author_username: 'test',
  author_display_name: '测试', author_avatar_hue: 210, author_follower_count: 0, author_id: 'author',
};
const game = (loadLocal) => `<!doctype html><meta charset="utf-8"><button id="submit">提交请求</button>
<script src="/games-hub-player.js"></script>
<script>
  function query(request) {
    return new Promise(resolve => {
      const {port1,port2} = new MessageChannel()
      window.cancel = () => port1.postMessage({type:'cancel'})
      port1.onmessage = e => { port1.close(); resolve(e.data) }
      const payload = typeof request === 'string' ? request : JSON.stringify(request)
      window.parent.postMessage({type:'games-hub:player-data',payload},'*',[port2])
    })
  }
  window.onBoot = (${loadLocal} ? GamesHubPlayer.local.load('draft') : GamesHubPlayer.saves.list())
    .then(result => ({ok:true,result}), e => ({ok:false,error:e.message}))
  document.querySelector('#submit').onclick = () => {
    const { category, title, data, playerId, action, id } = window.task
    if (!window.useSDK) return void (window.done = query(window.task))
    const operation = action === 'delete'
      ? GamesHubPlayer.shared.remove(category,id)
      : GamesHubPlayer.shared.publish(category,title,data,playerId)
    window.done = operation.then(result => ({ok:true,result}), e => ({ok:false,error:e.message}))
  }
</script>`;
const id = '00000000-0000-4000-8000-000000000001';
const entry = { id, title: '服务器标题', mine: true, createdAt: new Date().toISOString() };
const deck = { kind: 'shared', action: 'publish', category: 'deck', title: '猫与鱼', data: { sample: ['一个', '两个'] } };
const replay = { ...deck, category: 'replay', playerId: id, title: '本局回放' };
const remember = { kind: 'shared', action: 'remember', category: 'replay', playerId: id };
const browser = await chromium.launch({ channel, headless: true });
const context = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 1100, height: 810 } });
const requests = [], errors = [];
let account = user;
let auth;
let authFailure;
let loadLocal = true;
let loads = 0;

async function setup() {
  const page = await context.newPage();
  page.setDefaultTimeout(6000);
  page.on('pageerror', e => errors.push(e.message));
  await page.route('**/*', async route => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin !== origin) return route.abort();
    const path = url.pathname;
    if (path === '/' || path === '/play/fixture') return route.fulfill({ path: resolve(process.argv[2] || 'dist', 'index.html') });
    if (path === item.play_url) {
      loads++;
      return route.fulfill({ body: game(loadLocal), contentType: 'text/html; charset=utf-8',
        headers: { 'content-security-policy': 'sandbox allow-scripts allow-pointer-lock allow-forms allow-downloads' } });
    }
    if (path === '/api/auth/me' && auth) await auth.promise;
    if (path === '/api/auth/me' && authFailure) {
      return authFailure === 'offline' ? route.abort() : route.fulfill(authFailure);
    }
    if (path === '/api/auth/login') {
      account = user;
      return route.fulfill({ json: { user } });
    }
    if (path === '/api/auth/logout') account = null;
    if (path === '/games-hub-player.js') {
      return route.fulfill({ body: await readFile(new URL('games-hub-player.js', dist)), contentType: 'text/javascript' });
    }
    if (path === '/api/player-data/fixture') {
      const body = req.postDataJSON();
      requests.push({ body, headers: req.headers(), method: req.method() });
      if (body.kind !== 'shared') return route.fulfill({json:{private: true}});
      if (body.action === 'load') return route.fulfill({ json: { item: entry, data: deck.data } });
      if (body.action === 'remember') {
        if (body.playerId !== id) return route.fulfill({ status: 403, json: { error: '未找到近期参局记录' } });
        return route.fulfill({ json: { remembered: true } });
      }
      if (body.action === 'list') return route.fulfill({ json: { items: [entry], used: 1, limit: 5, more: false } });
      if (body.action === 'delete') return route.fulfill({ json: { removed: true } });
      if (body.title === '满额') return route.fulfill({ status: 409, json: { error: '回放数量已达上限' } });
      return route.fulfill({ json: { item: { ...entry, title: body.title } } });
    }
    const mocks = {
      '/api/auth/config': {}, '/api/auth/me': { user: account }, '/api/auth/logout': { user: null },
      '/api/games': { items: [item], total: 1 },
      '/api/games/fixture': item, '/api/games/fixture/play': { play_count: 1 }, '/api/games/fixture/comments': [],
    };
    if (Object.hasOwn(mocks, path)) return route.fulfill({ json: mocks[path] });
    if (/^\/assets\/[\w.-]+\.(js|css|png)$/.test(path)) {
      return route.fulfill({
        body: await readFile(new URL(path.slice(1), dist)),
        contentType: path.endsWith('.css') ? 'text/css' : path.endsWith('.js') ? 'text/javascript' : 'image/png',
      });
    }
    return route.fulfill({ status: 404 });
  });
  return page;
}

try {
  const page = await setup();
  const button = page.frameLocator('iframe').locator('#submit');
  const prompt = page.getByRole('dialog', { name: 'Games Hub 作品库' });
  const query = op => button.evaluate((_, task) => window.query(task), op);
  const boot = () => button.evaluate(() => window.onBoot);
  const start = async (task, useSDK = false) => {
    await button.evaluate((_, data) => { Object.assign(window, data); }, {task, useSDK});
    await button.click();
  };
  const done = () => button.evaluate(() => window.done);
  const load = async () => {
    await page.goto(origin + '/play/fixture', { waitUntil: 'domcontentloaded' });
    await button.waitFor();
  };
  const draft = '故事尚未填完\n还有 ()…';
  await load();
  assert.deepEqual(await boot(), { ok: true, result: { value: null } });
  assert.equal(await button.evaluate(() => window.origin), 'null');
  assert.deepEqual(await query({ kind: 'local', action: 'save', slot: 'draft', value: draft, previous: null }), { ok: true, result: { saved: true } });
  assert.equal((await query({ kind: 'local', action: 'save', slot: 'history', value: '历史' })).ok, true);
  auth = Promise.withResolvers();
  await load();
  auth.resolve();
  assert.equal((await boot()).result.value, draft);
  auth = undefined;
  assert.equal(loads, 2, 'resolving the initial account must not restart the game');
  assert.equal((await query({ kind: 'local', action: 'load', slot: 'history' })).result.value, '历史');
  assert.match((await query({ kind: 'local', action: 'save', slot: 'draft', value: null, previous: '过期' })).error, /另一页面/);
  assert.match((await query({ kind: 'local', action: 'save', slot: 'draft', value: '测'.repeat(350000) })).error, /1 MiB/);
  assert.equal((await query({ kind: 'local', action: 'load', slot: 'other' })).ok, false);
  assert.equal((await query({ kind: 'local', action: 'load', slot: 'draft' })).result.value, draft);
  item.id = 'other-game';
  await load();
  assert.equal((await boot()).result.value, null);
  item.id = 'fixture';
  account = { ...user, id: 'player-b' };
  await load();
  assert.equal((await boot()).result.value, null);
  account = user;
  await load();
  assert.equal((await boot()).result.value, draft);
  assert.equal(requests.length, 0, 'local drafts never go to the library service');
  console.log('Draft recovery, late auth, game/account isolation, separate history, stale and oversized writes passed');

  const otherPage = await setup();
  await otherPage.goto(origin + '/play/fixture');
  const otherButton = otherPage.frameLocator('iframe').locator('#submit');
  assert.equal((await otherButton.evaluate(() => window.onBoot)).result.value, draft);
  const results = await Promise.all([button, otherButton].map((b, i) =>
    b.evaluate((_, task) => window.query(task), { kind: 'local', action: 'save', slot: 'draft', previous: draft, value: String(i) })));
  assert.equal(results.filter(r => r.ok).length, 1);
  const winner = String(results.findIndex(r => r.ok));
  assert.equal((await query({ kind: 'local', action: 'load', slot: 'draft' })).result.value, winner);
  assert.equal((await query({ kind: 'local', action: 'save', slot: 'draft', previous: winner, value: null })).ok, true);
  assert.equal((await query({ kind: 'local', action: 'load', slot: 'draft' })).result.value, null);
  await otherPage.close();
  await page.bringToFront();
  console.log('Concurrent drafts from two tabs yield one successful writer, explicit clear passed');

  // Even a sandboxed sibling from an opaque origin cannot access this frame's drafts.
  const denied = await page.evaluate(() => new Promise(resolve => {
    const other = document.createElement('iframe');
    other.sandbox = 'allow-scripts';
    other.srcdoc = `<script>
      const {port1,port2} = new MessageChannel();
      port1.onmessage = () => window.parent.postMessage('leaked','*');
      const payload = JSON.stringify({kind:'local',action:'load',slot:'draft'});
      window.parent.postMessage({type:'games-hub:player-data',payload},'*',[port2]);
      setTimeout(() => window.parent.postMessage('no reply','*'), 150);
    <\/script>`;
    function result(event) {
      if (event.source !== other.contentWindow || typeof event.data !== 'string') return;
      window.removeEventListener('message', result);
      other.remove();
      resolve(event.data);
    }
    window.addEventListener('message', result);
    document.body.append(other);
  }));
  assert.equal(denied, 'no reply');
  for (const invalid of [
    { ...deck, url: 'invalid' }, { ...replay, playerId: undefined }, { ...deck, data: { x: 'a'.repeat(131072) } },
    { ...deck, data: { nested: [{ userId: user.id }] } }, { ...deck, title: 'X\nY' },
    { ...remember, data: replay.data }, { ...remember, category: 'deck' }, { ...remember, playerId: 'bad' },
    { ...remember, userId: 'other' }, { ...remember, title: '不接受游戏内容' },
    { kind: 'shared', action: 'load', category: 'deck', id: '../' }, { kind: 'shared', action: 'list', category: 'replay', offset: -1 },
  ]) assert.equal((await query(invalid)).ok, false);
  assert.equal(requests.length, 0);
  const list = await query({ kind: 'shared', action: 'list', category: 'deck', offset: 50 });
  assert.equal(list.result.items[0].title, entry.title);
  assert.equal(requests[0].body.offset, 50);
  assert.equal(requests[0].headers['x-games-hub-player'], user.id);
  console.log('Sibling, malformed, oversized and spoofed requests rejected, paginated public read passed');

  await start(replay);
  await prompt.waitFor();
  assert.match(await prompt.innerText(), /所有人.*录音/);
  assert.equal(requests.length, 1);
  assert.equal((await query(deck)).ok, false, 'concurrent mutation');
  await prompt.getByText('取消').click();
  assert.match((await done()).error, /取消/);
  assert.equal(requests.length, 1);
  assert.deepEqual(await button.evaluate((_, playerId) => window.GamesHubPlayer.shared.remember(playerId), id),
    { remembered: true });
  assert.equal(await prompt.count(), 0);
  assert.deepEqual(requests.at(-1).body, remember);
  assert.equal(requests.at(-1).headers['x-games-hub-player'], user.id);
  assert.match((await query({ ...remember, playerId: id.slice(0, -1) + '2' })).error, /未找到/);
  console.log('Private participation proof permits no content, uses the parent account and propagates rejection');
  await load();
  await start(deck, true);
  await prompt.getByText('确认公开', { exact: true }).click();
  assert.equal((await done()).result.item.title, deck.title);
  assert.deepEqual(requests.at(-1).body, deck);
  assert.equal(requests.at(-1).headers['x-games-hub-player'], user.id);
  await load();
  await start({ ...replay, title: '满额' });
  await prompt.getByText('确认公开', { exact: true }).click();
  assert.equal((await done()).error, '回放数量已达上限');
  assert.equal(requests.at(-1).body.playerId, id);
  await load();
  await start({...replay,data:{clip:'a'.repeat(700000)}}, true);
  await prompt.getByText('确认公开', { exact: true }).click();
  assert.equal((await done()).result.item.title, replay.title);
  await load();
  entry.mine = false;
  await start({ kind: 'shared', action: 'delete', category: 'deck', id });
  assert.match((await done()).error, /自己发布/);
  assert.equal(requests.at(-1).body.action, 'load');
  entry.mine = true;
  await load();
  await start({ kind: 'shared', action: 'delete', category: 'deck', id }, true);
  await prompt.waitFor();
  assert.match(await prompt.innerText(), /服务器标题/);
  assert.equal(requests.at(-1).body.action, 'load');
  await prompt.getByText('确认删除', { exact: true }).click();
  assert.equal((await done()).result.removed, true);
  assert.equal(requests.at(-1).headers['x-games-hub-player'], user.id);
  assert.equal(requests.at(-1).body.action, 'delete');
  for (const { body, headers } of requests) {
    const confirmed = body.kind === 'shared' && ['publish', 'delete'].includes(body.action);
    assert.equal(headers['x-games-hub-share-confirmed'], confirmed ? '1' : undefined);
  }
  assert(requests.every(r => r.method === 'POST' && r.headers['x-games-hub-player'] === user.id));
  console.log('Consent, concurrent prompt, denial, publish with actor, quota failure, verified removal passed');

  const count = requests.length;
  await load();
  await start(deck);
  await prompt.waitFor();
  await button.evaluate(() => window.cancel());
  await prompt.waitFor({ state: 'hidden' });
  assert.equal((await done()).ok, false);
  await load();
  await start(deck);
  await prompt.waitFor();
  await button.evaluate(() => location.reload());
  await prompt.waitFor({ state: 'hidden' });
  assert.equal(requests.length, count);
  const oldLoads = loads;
  await page.locator('[aria-label="账号菜单"]').click();
  await Promise.all([
    page.waitForResponse(r => r.url().endsWith(item.play_url)),
    page.getByText('退出登录', { exact: true }).click(),
  ]);
  await button.waitFor();
  assert(loads > oldLoads);
  assert.equal((await boot()).result.value, null);
  assert.match((await query(deck)).error, /登录.*切换草稿.*先导出.*再导入/);
  assert.match((await query(remember)).error, /登录/);
  assert.equal(requests.length, count);
  assert.equal((await query({ kind: 'shared', action: 'list', category: 'deck' })).ok, true);
  assert.equal(requests.at(-1).headers['x-games-hub-player'], undefined);
  assert.match((await query({kind:'custom',action:'list'})).error, /登录/);
  assert.deepEqual(await button.evaluate((_, id) => window.GamesHubPlayer.shared.load('deck',id), id),
    {item:entry, data:deck.data});
  assert.equal(requests.at(-1).headers['x-games-hub-player'], undefined);
  console.log('Port cancellation, reload, sign-out, guest isolation and anonymous reads passed');

  assert.equal((await query({ kind: 'local', action: 'save', slot: 'draft', value: '访客草稿' })).ok, true);
  assert.equal((await query({ kind: 'local', action: 'save', slot: 'history', value: '访客历史' })).ok, true);
  const beforeFailure = requests.length;
  for (authFailure of [
    'offline', { status: 503, json: { error: '繁忙' } }, { status: 204 }, { body: '<html></html>' },
    { json: {} }, { json: { user: {} } }, { json: { user: { id: 123 } } },
    { json: { user: { id: '   ' } } }, { json: { user: { id: 'guest' } } },
  ]) {
    auth = Promise.withResolvers();
    await load();
    auth.resolve();
    assert.match((await boot()).error, /无法确认登录状态.*导出.*刷新/);
    auth = undefined;
    for (const request of [
      { kind: 'local', action: 'load', slot: 'history' }, { kind: 'local', action: 'save', slot: 'draft', value: '覆盖' },
      { kind: 'local', action: 'save', slot: 'history', value: null }, remember, deck, { kind: 'shared', action: 'delete', category: 'deck', id },
    ]) assert.match((await query(request)).error, /无法确认登录状态/);
  }
  assert.equal(requests.length, beforeFailure, 'unverified accounts cannot mutate or register participation');
  assert.equal((await query({ kind: 'shared', action: 'list', category: 'deck' })).ok, true);
  assert.equal((await query({ kind: 'shared', action: 'load', category: 'deck', id })).ok, true);
  authFailure = undefined;
  await load();
  assert.equal((await boot()).result.value, '访客草稿');
  assert.equal((await query({ kind: 'local', action: 'load', slot: 'history' })).result.value, '访客历史');
  console.log('Failed, missing and malformed auth responses allow only public reads and preserve both guest slots');

  const login = async () => {
    await page.getByText('登录 / 注册', { exact: true }).click();
    await page.locator('#auth-username').fill('fixture');
    await page.locator('#auth-password').fill('synthetic-only');
    await page.getByText('立即登录', { exact: true }).click();
    await page.locator('[aria-label="账号菜单"]').waitFor();
  };
  await Promise.all([page.waitForResponse(r => r.url().endsWith(item.play_url)), login()]);
  assert.equal((await boot()).result.value, null);
  assert.equal((await query({ kind: 'local', action: 'load', slot: 'history' })).result.value, '历史');
  assert.equal((await query({ kind: 'local', action: 'save', slot: 'draft', value: draft })).ok, true);
  authFailure = 'offline';
  await load();
  assert.equal((await boot()).ok, false);
  await login();
  assert.equal((await query({ kind: 'local', action: 'load', slot: 'draft' })).result.value, draft);
  auth = Promise.withResolvers();
  await load();
  await login();
  assert.equal((await boot()).result.value, draft);
  const failed = page.waitForEvent('requestfailed', request => request.url().endsWith('/api/auth/me'));
  auth.resolve();
  await failed;
  assert.equal((await query({ kind: 'local', action: 'load', slot: 'draft' })).result.value, draft);
  const libraryCount = requests.length;
  const saved = await button.evaluate(async (_, version) => {
    const { saves, custom, shared, local } = window.GamesHubPlayer;
    await local.save('history', '新历史', '历史');
    const list = await shared.list('replay');
    for (const store of [saves,custom]) {
      await store.list();
      await store.load('slot');
      await store.save('slot',{chapter:1});
      await store.save('slot',{chapter:2},version);
      await store.remove('slot',version);
    }
    return {list,history:await local.load('history')};
  }, id);
  assert.equal(saved.history.value, '新历史');
  assert.equal(saved.list.items.length,1);
  assert.deepEqual(requests[libraryCount].body,{kind:'shared',action:'list',category:'replay',offset:0});
  for (const [index, kind] of ['save','custom'].entries()) {
    const start = libraryCount + 1 + index * 5;
    const group = requests.slice(start,start+5);
    assert(group.every(r=>r.headers['x-games-hub-player'] === user.id));
    assert(group.every(r=>r.headers['x-games-hub-share-confirmed'] === undefined));
    assert.deepEqual(group.map(r=>r.body),[
      {kind,action:'list'}, {kind,action:'load',slot:'slot'},
      {kind,action:'save',slot:'slot',data:{chapter:1},version:null},
      {kind,action:'save',slot:'slot',data:{chapter:2},version:id},
      {kind,action:'delete',slot:'slot',version:id},
    ]);
  }
  const after = requests.length;
  assert.match((await query({kind:'save',action:'save',slot:'slot',data:'a'.repeat(258*1024)})).error,/256 KiB/);
  assert.equal((await query({...deck,kind:'custom'})).ok,false);
  assert.equal((await query('{"kind":"shared","action":"publish","kind":"save"}')).ok,false);
  assert.equal(requests.length,after);
  assert.deepEqual(errors, []);
  console.log('SDK local, shared and private methods, unmodified save/custom wire format and request limits passed');
  console.log('Guest-to-account login, recovery and late /auth/me failure after a successful login passed');

  // The explore card starts a frame before the detail request completes.
  // Hold that request until the signed-in refresh has returned.
  account = null;
  auth = authFailure = undefined;
  const firstDetail = Promise.withResolvers();
  await page.route(origin + '/api/games/fixture', async route => {
    await firstDetail.promise;
    await route.fallback();
  }, { times: 1 });
  await page.goto(origin + '/');
  await page.evaluate(() => {
    window.addEventListener('message', ({ data }) => {
      if (data?.type === 'games-hub:player-data') window.draftRequested = true;
    });
  });
  await page.getByRole('button', { name: '开始试玩 ' + item.title }).click();
  await page.waitForFunction(() => window.draftRequested);
  const guestLoads = loads;
  try {
    await login();
    await page.locator('h1').filter({ hasText: item.title }).waitFor();
  } finally {
    firstDetail.resolve();
  }
  assert.equal((await boot()).result.value, draft, 'late guest read must not reach the signed-in frame');
  assert.equal(loads, guestLoads + 1);
  assert.equal((await query({ kind: 'local', action: 'load', slot: 'draft' })).result.value, draft);

  account = null;
  loadLocal = false;
  await load();
  assert.match((await boot()).error, /登录/);
  const cloudLoads = loads;
  await login();
  assert.equal((await query({ kind: 'save', action: 'list' })).ok, true);
  assert.equal(loads, cloudLoads, 'cloud-only games must survive guest sign-in');
  assert.deepEqual(errors, []);
  console.log('Guest draft pending during sign-in is isolated, cloud-only game stays mounted');
} finally {
  await browser.close();
}
