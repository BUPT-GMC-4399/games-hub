// node tests/desktop-player.mjs <Vite build directory>. All requests stay in Playwright.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { chromium } from 'playwright-core';

const dist = process.argv[2] ?? 'dist';
const browser = await chromium.launch({
  headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
  args: ['--mute-audio'],
});
try {
  const page = await browser.newPage();
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on('pageerror', err => { console.error(err.message); errors.push(err.message); });
  let signedIn = false;
  const user = { id: 'pilot', username: 'pilot', display_name: 'Pilot' };
  const game = {
    id: 'game', title: 'Echo', slug: 'echo', kind: 'single_html',
    play_url: '/play-files/test/index.html', tags: [], file_size_bytes: 100, author_username: 'pilot', author_display_name: 'Pilot', author_avatar_hue: 48, author_id: 'pilot',
    play_count: 1, like_count: 0, summary: '', description: '', created_at: new Date().toISOString(),
  };
  await page.addInitScript(() => {
    window.messages = [];
    window.ipc = { postMessage: data => window.messages.push(JSON.parse(data)) };
  });
  await page.route('**/*', route => {
    const { pathname, origin } = new URL(route.request().url());
    if (origin !== 'https://hub.test') return route.abort();
    if (/^\/assets\/[\w.-]+$/.test(pathname)) return route.fulfill({ path: join(dist, pathname) });
    if (pathname === '/api/auth/me') return route.fulfill({ json: { user: signedIn ? user : null } });
    if (pathname === '/api/games/echo') return route.fulfill({ json: game });
    if (pathname === game.play_url) return route.fulfill({ contentType: 'text/html', body:
      '<main>Game</main><script>parent.postMessage({type:"games-hub:desktop-pose",x:1,y:2,z:3,yaw:90},"*")</script>' });
    if (pathname.startsWith('/api/')) return route.fulfill({ json: pathname.endsWith('/comments') ? [] : {} });
    return route.fulfill({ path: join(dist, 'index.html') });
  });
  const frame = page.locator('iframe');
  await page.goto('https://hub.test/desktop/play/echo');
  await page.getByText(/请在 Games Hub 桌面端重新登录/).waitFor();
  assert.equal(await frame.count(), 0);
  signedIn = true;
  await page.reload();
  await page.frameLocator('iframe').getByText('Game').waitFor();
  assert.equal(await page.locator('header, footer, nav').count(), 0);
  assert.equal(await page.getByText('返回广场').count(), 0);
  assert.ok(!(await frame.getAttribute('sandbox')).includes('allow-same-origin'));
  for (const [width, height] of [[1096, 736], [703, 512]]) {
    await page.setViewportSize({ width, height });
    assert.deepEqual(await frame.boundingBox(), { x: 0, y: 0, width, height });
  }
  await page.waitForFunction(() => ['ready','pose'].every(type => window.messages.some(m => m.type === type)));
  assert.deepEqual(await page.evaluate(() => window.messages.find(m => m.type === 'pose')),
    { type: 'pose', x: 1, y: 2, z: 3, yaw: 90 });
  await page.evaluate(() => window.dispatchEvent(new Event('games-hub:open-console')));
  await page.getByRole('dialog').waitFor();
  await page.goto('https://hub.test/play/echo');
  await page.getByText('返回广场').waitFor();
  await page.locator('footer').waitFor();
  await page.frameLocator('iframe').getByText('Game').waitFor();
  assert.deepEqual(await page.evaluate(() => window.messages), []);
  assert.deepEqual(errors, []);
  console.log('Desktop player, sandbox, login, pose, console, resize and ordinary play page OK');
} finally {
  await browser.close();
}
