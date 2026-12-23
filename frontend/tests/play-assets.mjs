// Run after npm run build. Playwright request routing disables HTTP caching,
// so count requests on a real loopback server using only synthetic game files.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { chromium } from 'playwright-core';

const dist = resolve(process.argv[2] || 'dist');
const runtime = await Promise.all(['play-runtime', 'play-asset-cache', 'play-diagnostics'].map(
  name => readFile(new URL('../../backend/src/' + name + '.js', import.meta.url), 'utf8')));
const fixture = '<!doctype html><script>' + runtime.join('\n') + '</script><p>fixture</p>';
const bundle = n => '/play-files/r5-00000000-0000-4000-8000-00000000000' + n + '/';
const game = {
  id: 'fixture', slug: 'fixture', title: 'Fixture', kind: 'zip_bundle', status: 'published',
  tags: [], like_count: 0, play_count: 0, file_size_bytes: 100, author_username: 'test',
  author_id: 'test', author_display_name: 'Test', author_avatar_hue: 210, author_follower_count: 0,
  created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
};
const calls = [];
let version = 1;
const size = 10 * 1024 * 1024 + 63000;
const sandbox = 'sandbox allow-scripts allow-pointer-lock allow-forms allow-downloads';
const server = createServer(async (req, res) => {
  const path = req.url.split('?')[0];
  res.setHeader('Cache-Control', 'no-store');
  if (path === '/play/fixture' || /^\/assets\/[\w.-]+\.(css|js|png)$/.test(path)) {
    const file = path === '/play/fixture' ? 'index.html' : path.slice(1);
    res.setHeader('Content-Type', {js:'text/javascript', css:'text/css', png:'image/png', html:'text/html'}[file.split('.').pop()]);
    return res.end(await readFile(join(dist, file)));
  }
  if (path.startsWith('/api/')) {
    const mocks = {
      '/api/auth/config': {}, '/api/auth/me': {user:null}, '/api/games': {items:[], total:0},
      '/api/games/fixture': {...game, play_url: bundle(version) + 'index.html'},
      '/api/games/fixture/play': {play_count:1}, '/api/games/fixture/comments': [],
    };
    res.setHeader('Content-Type', 'application/json');
    return res.end(JSON.stringify(mocks[path] ?? {}));
  }
  res.setHeader('Content-Security-Policy', sandbox);
  res.setHeader('Access-Control-Allow-Origin', '*');
  if (path === bundle(version) + 'index.html') {
    res.setHeader('Content-Type', 'text/html');
    return res.end(fixture);
  }
  if (path.endsWith('.bin')) {
    calls.push({path, cookie:req.headers.cookie, origin:req.headers.origin});
    if (path.endsWith('/missing.bin')) return res.writeHead(404).end();
    const bytes = Buffer.alloc(size, version);
    res.writeHead(200, {'Content-Type':'application/octet-stream', 'Content-Length':size,
      'Cache-Control':'public, max-age=31536000, immutable'});
    res.write(bytes.subarray(0, 1024));
    return setTimeout(() => res.end(bytes.subarray(1024)), 80);
  }
  res.writeHead(404).end();
});
await new Promise(done => server.listen(0, '127.0.0.1', done));
const origin = 'http://127.0.0.1:' + server.address().port;
const profile = await mkdtemp(join(tmpdir(), 'hub-asset-test-'));
const channel = process.env.PLAYWRIGHT_CHANNEL || (process.platform === 'win32' ? 'msedge' : undefined);
const launch = () => chromium.launchPersistentContext(profile, {channel, headless:true});
let context;

async function open() {
  const page = await context.newPage();
  await page.goto(origin + '/play/fixture');
  await page.frameLocator('iframe').getByText('fixture').waitFor({timeout:10000});
  const frame = page.frames().find(f => f.url().includes('/play-files/'));
  assert.equal(await frame.evaluate(() => window.origin), 'null');
  return {page, frame};
}
async function read(frame, cache = 'force-cache') {
  const result = await frame.evaluate(async cache => {
    const response = await fetch('parts/main.bin', {cache, signal:new AbortController().signal});
    const bytes = new Uint8Array(await response.arrayBuffer());
    return [bytes.length, bytes[0], bytes.at(-1)];
  }, cache);
  assert.deepEqual(result, [size, version, version]);
}

try {
  context = await launch();
  await context.addCookies([{url:origin, name:'test', value:'private'}]);
  const first = await open();
  await read(first.frame);
  assert.deepEqual(calls, [{path:bundle(1) + 'parts/main.bin', cookie:undefined, origin:undefined}]);
  await first.page.close();
  await context.close();
  context = await launch();
  const second = await open();
  await read(second.frame);
  assert.equal(calls.length, 1, 'same version fetched again after browser restart');
  await read(second.frame, 'reload');
  assert.equal(calls.length, 2);
  await second.page.close();
  version++;
  const {frame} = await open();
  await read(frame);
  assert.equal(calls.length, 3);
  const rejected = await frame.evaluate(paths => Promise.all(paths.map(path => new Promise(resolve => {
    const {port1, port2} = new MessageChannel();
    port1.onmessage = e => { port1.close(); resolve(e.data === null); };
    parent.postMessage({type:'games-hub:asset', path, cache:'force-cache'}, '*', [port2]);
  }))), ['/api/auth/me', bundle(1) + 'file.bin', bundle(2) + '../file.bin', bundle(2) + '%2e%2e/file.bin',
    bundle(2) + 'file.bin?x', bundle(2) + 'file.js', 'https://example.invalid/file.bin']);
  assert.ok(rejected.every(Boolean));
  assert.equal(calls.length, 3);
  assert.equal(await frame.evaluate(async () => {
    const controller = new AbortController();
    const res = await fetch('cancel.bin', {cache:'force-cache', signal:controller.signal});
    const reader = res.body.getReader();
    const {value} = await reader.read();
    controller.abort();
    try { while (!(await reader.read()).done) {} } catch (e) { return e.name === 'AbortError' && value.length < 10485760; }
    return false;
  }), true);
  assert.equal(await frame.evaluate(async () =>
    (await fetch('missing.bin', {cache:'force-cache'})).status), 404);
  await context.addInitScript(() => { window.structuredClone = undefined; });
  version++;
  const fallback = await open();
  const before = calls.length;
  await read(fallback.frame);
  assert.equal(calls.length, before + 1);
  assert.equal(calls.at(-1).origin, 'null', 'unsupported browser should fetch in the opaque frame');
  console.log('PASS: streamed', size, 'bytes, 0 repeat GETs after restart, reload, update, isolation, abort, 404 and fallback');
} finally {
  await context?.close();
  server.close();
  await rm(profile, {recursive:true, force:true, maxRetries:3});
}
