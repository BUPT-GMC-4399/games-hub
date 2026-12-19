// From frontend/: npm run build && npm run test:recorder
// Windows uses installed Edge. Else use npx playwright-core install chromium
// or set PLAYWRIGHT_CHANNEL=chrome. Pass an alternate build directory with
// npm run test:recorder -- ../targets/frontend.
// All HTTP responses are local. Only Chromium's fake microphone is used.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';

const dist = pathToFileURL(resolve(process.argv[2] || 'dist') + '/');
const channel = process.env.PLAYWRIGHT_CHANNEL || (process.platform === 'win32' ? 'msedge' : undefined);
const origin = 'https://player.test';
const user = { id: 'test', username: 'test', display_name: '测试员', avatar_hue: 230 };
const item = {
  id: 'fixture',
  title: '录音联测',
  status: 'published',
  slug: 'fixture',
  tags: [],
  like_count: 0,
  play_count: 0,
  file_size_bytes: 1234,
  kind: 'zip_bundle',
  created_at: new Date().toISOString(),
  updated_at: new Date().toISOString(),
  author_username: 'tester',
  author_display_name: '测试作者',
  author_avatar_hue: 210,
  author_follower_count: 0,
  author_id: 'tester',
  play_url: '/play-files/test/index.html',
};
const fixtures = {
  '/api/auth/config': {},
  '/api/auth/me': { user },
  '/api/games/fixture': item,
  '/api/games/fixture/play': { play_count: 1 },
  '/api/games/fixture/comments': [],
  '/api/games/fixture/multiplayer-ticket': { ticket: 'local-test', voice_ticket: null },
};
const csp = 'sandbox allow-scripts allow-pointer-lock allow-forms allow-downloads';
const html = `<!doctype html><meta charset="utf-8">
<button id="probe">直接录音</button><button id="ticket">连接</button>
<button id="open">请求录音</button><button id="abort">取消请求</button>
<output></output>
<script>
const result = value => document.querySelector('output').textContent = value
const request = (msg, reply) => {
  const {port1,port2} = new MessageChannel()
  port1.onmessage = e => reply(e.data)
  parent.postMessage(msg, '*', [port2])
  return port1
}
document.querySelector('#probe').onclick = async () => {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({audio:true})
    stream.getTracks().forEach(t=>t.stop())
    result('unexpected consent')
  } catch(e) {result(e.name)}
}
document.querySelector('#ticket').onclick = () => request({type:'games-hub:multiplayer-ticket'}, d => {
  if (!d.ok || !d.ticket) result('unexpected ticket response')
  else if (d.voice) result('voice available')
  else result(d.recording ? 'recording only' : 'multiplayer only')
})
let port
document.querySelector('#open').onclick = () => {
  result('requesting')
  port = request({type:'games-hub:record-audio',version:1}, d =>
    result(d.blob instanceof Blob && d.blob.size > 0 ? 'audio' : d.status || d.error))
}
document.querySelector('#abort').onclick = () => port.postMessage({type:'cancel'})
</script>`;

const browser = await chromium.launch({
  channel,
  headless: true,
  args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
});
try {
  const page = await browser.newPage({ serviceWorkers: 'block', viewport: { width: 1100, height: 810 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.setDefaultTimeout(8000);
  let auth, ticket;
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    if (url.origin !== origin) return route.abort();
    if (path === '/play/fixture')
      return route.fulfill({ body: await readFile(new URL('index.html', dist)), contentType: 'text/html' });
    if (path === item.play_url)
      return route.fulfill({
        body: html,
        contentType: 'text/html; charset=utf-8',
        headers: { 'content-security-policy': csp },
      });
    if (path === '/api/auth/me' && auth) await auth.promise;
    if (path.endsWith('/multiplayer-ticket') && ticket) await ticket.promise;
    if (Object.hasOwn(fixtures, path)) return route.fulfill({ json: fixtures[path] });
    if (/^\/assets\/[\w.-]+\.(js|css|png)$/.test(path))
      return route.fulfill({
        body: await readFile(new URL(path.slice(1), dist)),
        contentType: path.endsWith('.css') ? 'text/css' : path.endsWith('.js') ? 'text/javascript' : 'image/png',
      });
    return route.fulfill({ status: 404 });
  });
  await page.routeWebSocket(/.*/, (ws) => {
    errors.push('unplanned socket');
    ws.close();
  });
  await page.addInitScript(() => {
    if (window !== window.top) return;
    window.tracks = [];
    window.calls = 0;
    const devices = navigator.mediaDevices;
    const capture = devices.getUserMedia.bind(devices);
    devices.getUserMedia = async (options) => {
      window.calls++;
      if (window.deny) throw new DOMException('fixture', 'NotAllowedError');
      const stream = await capture(options);
      window.tracks.push(...stream.getTracks());
      if (window.hold)
        await new Promise((resolve) => {
          window.release = resolve;
        });
      return stream;
    };
  });
  const frame = page.frameLocator('iframe');
  const action = (name) => page.locator('[data-recorder=' + name + ']');
  const output = (text) => frame.locator('output').filter({ hasText: text }).waitFor();
  const calls = () => page.evaluate(() => window.calls);
  const released = () =>
    page.waitForFunction(() => window.tracks.length && window.tracks.every((t) => t.readyState === 'ended'));
  const open = async () => {
    await frame.locator('#open').press('Enter');
    await action('start').waitFor();
    await output('ready');
  };
  const start = async () => {
    await action('start').click();
    await action('stop').waitFor();
    await output('recording');
  };
  // Each scenario starts with a new app instance, including the normal API
  // lifecycle, to avoid relying on the length of the request rate limit.
  async function setup({ unsupported = false, voice = false } = {}) {
    await page.goto(origin + '/play/fixture');
    await frame.locator('#ticket').waitFor();
    await page.locator('[aria-label="账号菜单"]').waitFor();
    if (unsupported)
      await page.evaluate(() => {
        MediaRecorder.isTypeSupported = () => {
          throw new Error('codec probe failed');
        };
      });
    await frame.locator('#ticket').press('Enter');
    await output(voice ? 'voice available' : unsupported ? 'multiplayer only' : 'recording only');
  }
  // Complete the initial auth lookup while the ticket request is in flight.
  auth = Promise.withResolvers();
  ticket = Promise.withResolvers();
  await page.goto(origin + '/play/fixture', { waitUntil: 'domcontentloaded' });
  await Promise.all([
    page.waitForRequest((req) => req.url().endsWith('/multiplayer-ticket')),
    frame.locator('#ticket').press('Enter'),
  ]);
  auth.resolve();
  await page.locator('[aria-label="账号菜单"]').waitFor();
  ticket.resolve();
  await output('recording only');
  await setup({ unsupported: true });
  assert.equal(await calls(), 0);
  console.log('A late auth response and unsupported codecs do not break multiplayer');
  assert.equal(await frame.locator('body').evaluate(() => window.origin), 'null');
  assert.equal(await page.locator('iframe').getAttribute('sandbox'), csp.slice(8));
  await frame.locator('#probe').press('Enter');
  await output(/NotAllowedError|SecurityError/);
  console.log('Opaque frame getUserMedia:', await frame.locator('output').innerText());
  await setup();
  await open();
  assert.equal(await action('start').evaluate((e) => e === document.activeElement), false);
  assert.equal(await calls(), 0);
  await action('cancel').click();
  await output('已取消');
  assert.equal(await calls(), 0);
  await setup();
  await page.evaluate(() => {
    window.deny = true;
  });
  await open();
  await action('start').click();
  await output('无法录音');
  assert.equal(await calls(), 1);
  console.log('Explicit consent, no voice ticket, cancel before permission and denial passed');
  await setup();
  await page.evaluate(() => {
    window.hold = true;
  });
  await open();
  await action('start').click();
  await page.waitForFunction(() => !!window.release);
  await action('cancel').click();
  await output('已取消');
  await page.waitForTimeout(1050);
  await open();
  await action('start').click();
  await output('等待上次授权');
  assert.equal(await calls(), 1);
  await page.evaluate(() => window.release());
  await released();
  await setup();
  await open();
  await start();
  await frame.locator('#abort').click();
  await released();
  await output('已取消');
  console.log('Cancelled while awaiting permission and during capture: every track ended');
  await setup();
  await open();
  await start();
  await page.getByRole('button', { name: '重开', exact: true }).click();
  await released();
  assert.equal(await action('stop').count(), 0);
  console.log('Remounting iframe stopped the microphone');
  await setup();
  await open();
  await start();
  await page.waitForFunction(() => window.tracks[0].readyState === 'live');
  await page.waitForTimeout(1050);
  await action('stop').click();
  await action('share').waitFor();
  await released();
  assert.equal(await frame.locator('output').textContent(), 'recording');
  await start();
  await page.waitForTimeout(1050);
  await action('stop').click();
  await action('share').waitFor();
  await released();
  assert.equal(await calls(), 2);
  assert.equal(await frame.locator('output').textContent(), 'recording');
  await action('share').click();
  await output('audio');
  console.log('Retake, release before review, and delivery only after explicit sharing passed');

  // One local mic and seven simulated remote seats on the same play page.
  const ids = Array.from({ length: 8 }, (_, i) => `00000000-0000-4000-8000-00000000000${i}`);
  const room = { player_id: ids[0], code: 'ABCD2345', session: 'test-session' };
  let relay;
  const upload = Promise.withResolvers();
  fixtures['/api/games/fixture/multiplayer-ticket'].voice_ticket = 'local-voice';
  await page.routeWebSocket('wss://player.test/multiplayer/voice', ws => {
    relay = ws;
    ws.onMessage(data => {
      if (typeof data !== 'string') return upload.resolve(data.length);
      const event = JSON.parse(data);
      if (event.type === 'connect' && event.ticket === 'local-voice') {
        ws.send(JSON.stringify({ type: 'room', ...room }));
      } else if (event.type === 'join' && event.session === room.session) {
        ws.send(JSON.stringify({ type: 'listeners', count: 8 }));
      } else if (event.type !== 'leave') errors.push('unexpected voice event');
    });
  });
  await setup({ voice: true });
  await page.evaluate(() => {
    // Chromium can bypass Playwright routes for worklet loads. Resolve the
    // built asset via the intercepted page fetch, then run it in the worklet.
    const load = Worklet.prototype.addModule;
    Worklet.prototype.addModule = async function (url) {
      const blob = URL.createObjectURL(await (await fetch(url)).blob());
      try { await load.call(this, blob); }
      finally { URL.revokeObjectURL(blob); }
    };
    window.gains = {};
    const connect = AudioWorkletNode.prototype.connect;
    AudioWorkletNode.prototype.connect = function (...args) {
      window.voiceContext = this.context;
      const post = this.port.postMessage.bind(this.port);
      this.port.postMessage = (data, transfer) => {
        if (data.pcm) window.gains[data.id] = data.gain;
        if (data.type === 'flush') window.flushed = true;
        post(data, transfer);
      };
      return connect.apply(this, args);
    };
  });
  const voiceButton = name => page.getByRole('button', { name, exact: true });
  await voiceButton('加入语音').click();
  await page.getByText('8 人 · 仅收听').waitFor();
  assert.equal(await calls(), 0);
  await voiceButton('开麦').click();
  await voiceButton('关麦').waitFor();
  assert.equal(await Promise.race([upload.promise, page.waitForTimeout(5000)]), 640);
  const volumes = Object.fromEntries(ids.map((id, i) => [id, (i - 1) / 8]));
  await frame.locator('body').evaluate((_, msg) => parent.postMessage(msg, '*'), {
    type: 'games-hub:voice', code: room.code, player_id: ids[0], transmit: false, volumes,
  });
  await page.getByText('游戏暂停发言').waitFor();
  for (const id of ids.slice(1)) relay.send(Buffer.concat([Buffer.from(id), Buffer.alloc(640)]));
  await page.waitForFunction(() => Object.keys(window.gains).length === 7);
  delete volumes[ids[0]];
  assert.deepEqual(await page.evaluate(() => window.gains), volumes);
  await page.evaluate(() => window.voiceContext.suspend());
  await page.waitForFunction(() => window.flushed);
  await page.evaluate(() => { window.gains = {}; });
  relay.send(Buffer.concat([Buffer.from(ids[1]), Buffer.alloc(640)]));
  relay.send(JSON.stringify({ type: 'listeners', count: 7 }));
  await page.getByText('7 人 · 已开麦').waitFor();
  assert.deepEqual(await page.evaluate(() => window.gains), {});
  await page.evaluate(() => window.voiceContext.resume());
  await open();
  await action('start').click();
  await output('请先在房间语音栏关麦');
  assert.equal(await calls(), 1);
  await voiceButton('退出语音').click();
  await released();
  assert.deepEqual(errors, []);
  console.log('Seven peer volume controls, audio suspension, live capture and gated mic exclusivity passed');
} finally {
  await browser.close();
}
