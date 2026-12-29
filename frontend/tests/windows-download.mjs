// Run against a disposable, locally hosted Games Hub and PostgreSQL database.
// No native code runs here. The file is an inert synthetic PE header.
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';

const baseURL = process.env.GAMES_HUB_TEST_URL;
assert.match(baseURL ?? '', /^http:\/\/127\.0\.0\.1:\d+$/, 'Set GAMES_HUB_TEST_URL to a disposable local server');
const channel = process.env.PLAYWRIGHT_CHANNEL || (process.platform === 'win32' ? 'msedge' : undefined);
const browser = await chromium.launch({ channel, headless: true });
const suffix = randomUUID().slice(0, 8);
const exe = Buffer.alloc(512);
exe.write('MZ');
exe.writeUInt32LE(64, 60);
exe.write('PE', 64);
exe.writeUInt16LE(0x8664,68);
exe[70] = 1;
exe[84] = 240;
exe[86] = 2;
exe.writeUInt16LE(0x20b,88);
exe[156] = 3;
const file = (buffer, name='sample.exe') => ({name, mimeType:'application/octet-stream', buffer});
const pathFor = game => '/api/native/' + game.id + '/' + game.windows_entry_file.slice(0,64);
const html = file(Buffer.from('<!doctype html><p>Browser game</p>'),'index.html');

try {
  const context = await browser.newContext({baseURL});
  await context.addInitScript(() => {
    window.lockRequests = 0;
    Object.defineProperty(Element.prototype,'requestPointerLock',{value(){window.lockRequests++; throw Error('Pointer lock disabled');}});
  });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const api = context.request;
  const register = async client => {
    const response = await client.post('/api/auth/register',{data:{
      username:'pilot'+randomUUID().slice(0,8), password:randomUUID()
    }});
    assert.ok(response.ok(),await response.text());
  };
  await register(api);
  await page.goto('/manage/games/new');
  await page.fill('[name=title]', 'Windows '+suffix);
  await page.fill('[name=slug]', 'build-'+suffix);
  await page.selectOption('[name=status]','published');
  await page.setInputFiles('[name=game_file]',html);
  await page.setInputFiles('[name=windows_file]',file(exe));
  const saved = page.waitForResponse(r=>r.url()===baseURL+'/api/games' && r.request().method()==='POST');
  await page.locator('form:has([name=windows_file]) button[type=submit]').click();
  const result = await saved;
  assert.ok(result.ok(),await result.text());
  const game = await result.json();
  const edit = '/api/my-games/'+game.id;
  const play = '/play/'+game.slug;
  const original = pathFor(game);
  assert.equal(game.kind,'single_html');
  assert.ok(game.play_url);
  const sha = createHash('sha256').update(exe).digest('hex');
  assert.equal(game.windows_entry_file,sha+'.exe');
  assert.equal(game.windows_size_bytes,exe.length);
  const catalog = async () => (await (await api.get('/api/games?kind=windows_exe&q='+suffix)).json()).items;
  assert.equal((await catalog())[0]?.id,game.id);
  const other = await browser.newContext({baseURL});
  assert.equal((await other.request.get(original)).status(),401);
  await register(other.request);
  assert.equal((await other.request.patch(edit,{multipart:{remove_windows:'true'}})).status(),403);
  await other.close();
  const patch = async multipart => {
    const res = await api.patch(edit,{multipart});
    assert.ok(res.ok(),await res.text());
    return res.json();
  };
  await page.goto(play);
  const download = page.getByRole('button',{name:/下载 Windows 版/});
  await download.click();
  assert.equal(await page.locator('iframe').count(),1);
  assert.equal(await page.getByRole('dialog').locator('code').textContent(),sha);
  await page.getByRole('button',{name:'取消'}).click();
  await download.click();
  const incoming = page.waitForEvent('download');
  await page.getByRole('link',{name:'下载 EXE'}).click();
  const downloaded = await incoming;
  assert.deepEqual(await readFile(await downloaded.path()),exe);
  await downloaded.delete();
  const headers = (await api.get(original)).headers();
  assert.match(headers['content-disposition'],/^attachment;.*\.exe"/);
  assert.equal(headers['content-type'],'application/octet-stream');
  assert.equal(headers['x-content-type-options'],'nosniff');
  assert.equal((await api.get('/play-files/'+game.id+'/'+sha+'.exe')).status(),404);
  assert.equal((await api.patch(edit,{multipart:{remove_windows:'true',windows_file:file(exe)}})).status(),400);
  assert.equal((await api.patch(edit,{multipart:{windows_file:file(Buffer.from('not a PE'))}})).status(),400);
  assert.ok((await api.get(original)).ok());
  await patch({status:'draft'});
  assert.equal((await api.get(original)).status(),404);
  assert.deepEqual(await catalog(),[]);
  const dual = await patch({status:'published', game_file:html});
  assert.equal(dual.windows_entry_file,game.windows_entry_file);
  assert.notEqual(dual.play_url,game.play_url);
  assert.equal(dual.kind,'single_html');
  assert.equal((await catalog())[0]?.windows_entry_file,game.windows_entry_file);
  await page.setViewportSize({width:390,height:844});
  await page.goto(play);
  await page.frameLocator('iframe').getByText('Browser game').waitFor();
  await download.click();
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth && !document.pointerLockElement));
  await page.getByRole('button',{name:'取消'}).click();
  const replacement = await patch({windows_file:file(Buffer.concat([exe,Buffer.from('v2')]))});
  assert.equal(replacement.play_url,dual.play_url);
  assert.notEqual(replacement.windows_entry_file,game.windows_entry_file);
  assert.equal((await api.get(original)).status(),404);
  const web = await patch({remove_windows:'true'});
  assert.equal(web.play_url,dual.play_url);
  assert.deepEqual(await catalog(),[]);
  assert.equal((await api.get(pathFor(replacement))).status(),404);
  await page.reload();
  await page.frameLocator('iframe').getByText('Browser game').waitFor();
  assert.equal(await download.count(),0);
  const last = await patch({windows_file:file(exe)});
  if (process.argv.includes('--showcase')) {
    const { exerciseShowcase } = await import('./game-showcase.mjs');
    await exerciseShowcase({browser, baseURL, page, api, patch, play, edit, game:last, html, file, exe});
  }
  assert.ok((await api.delete(edit)).ok());
  assert.equal((await api.get(pathFor(last))).status(),404);
  assert.deepEqual(errors,[]);
  console.log('Dual release, login, author permissions, download, replacement, draft and removal passed.');
} finally {
  await browser.close();
}
