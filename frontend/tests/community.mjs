// Use an isolated local service. The test creates a temporary participant, two games and a jam.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { chromium } from 'playwright-core';

const baseURL = process.env.GAMES_HUB_TEST_URL;
assert.match(baseURL ?? '', /^http:\/\/127\.0\.0\.1:\d+$/, 'Set GAMES_HUB_TEST_URL to a disposable local server');
const username = process.env.GAMES_HUB_TEST_ADMIN;
const password = process.env.GAMES_HUB_TEST_PASSWORD;
assert.ok(username && password, 'Provide a local test administrator');
const channel = process.env.PLAYWRIGHT_CHANNEL || (process.platform === 'win32' ? 'msedge' : undefined);
const browser = await chromium.launch({ channel, headless: true });
const errors = [];
const suffix = randomUUID().slice(0, 8);
const gameIds = [];
let eventId;

async function client(width) {
  const page = await browser.newPage({ baseURL, viewport: { width, height: 850 }, timezoneId: 'Asia/Shanghai' });
  page.setDefaultTimeout(10000);
  page.on('pageerror', e => errors.push(e.message));
  await page.route('https://**', route => route.abort());
  return page;
}

const button = (page, name) => page.getByRole('button', { name, exact: true });
const local = hours => new Date(Date.now() + (hours + 8) * 3600000).toISOString().slice(0, 16);
async function submit(page, path, method, name) {
  const saved = page.waitForResponse(r => r.url() === baseURL + path && r.request().method() === method);
  await button(page, name).click();
  const response = await saved;
  assert.ok(response.ok(), await response.text());
  return response.json();
}

async function publish(page, slug, ai) {
  assert.equal(await page.getByRole('radio', { name: 'AI-Slop' }).isChecked(), ai);
  await page.fill('[name=title]', slug);
  await page.fill('[name=slug]', slug);
  await page.selectOption('[name=status]', 'published');
  await page.setInputFiles('[name=game_file]', {
    name: 'index.html', mimeType: 'text/html', buffer: Buffer.from('<!doctype html><h1>Jam</h1>'),
  });
  const game = await submit(page, '/api/games', 'POST', '发布作品');
  gameIds.push(game.id);
  assert.equal(game.category === 'AI-Slop', ai);
  await page.waitForURL(url => url.pathname === '/manage/games/' + game.id);
  return game;
}

const admin = await client(1280);
const player = await client(375);
try {
  assert.ok((await admin.request.post('/api/auth/login', { data: { username, password } })).ok());
  assert.ok((await player.request.post('/api/auth/register', {
    data: { username: 'jam' + suffix, password: randomUUID() },
  })).ok());
  assert.equal((await player.request.get('/api/admin/events')).status(), 403);

  await admin.goto('/admin');
  await button(admin, '活动管理').click();
  await button(admin, '新建活动').click();
  const title = 'Game Jam ' + suffix;
  await admin.getByLabel('活动名称').fill(title);
  await admin.getByLabel('开始时间').fill(local(-1));
  await admin.getByLabel('投稿截止时间').fill(local(-2));
  assert.ok(await button(admin, '发布活动').isDisabled());
  await admin.getByLabel('投稿截止时间').fill(local(2));
  ({ id: eventId } = await submit(admin, '/api/admin/events', 'POST', '保存草稿'));
  const url = '/events/' + eventId;
  const edit = '/api/admin' + url;
  assert.equal((await player.request.get('/api' + url)).status(), 404);
  await admin.getByRole('heading', { name: '编辑活动' }).waitFor();
  await admin.getByLabel(/活动主题/).fill('Signal');
  await submit(admin, edit, 'PUT', '发布活动');

  await player.goto('/events');
  await player.getByRole('link', { name: new RegExp(title) }).click();
  await player.getByText('主题 · Signal').waitFor();
  await button(player, '立即报名').click();
  await button(player, '上传新作品').click();
  const first = await publish(player, 'normal-' + suffix, false);
  await button(player, '返回活动').click();
  await player.getByLabel('选择参赛作品').selectOption(first.id);
  await button(player, '提交作品').click();
  await player.getByText('已提交「' + first.title + '」').waitFor();
  await admin.reload();
  await admin.locator('#participants summary').click();
  await admin.getByText('@jam' + suffix, { exact: true }).first().waitFor();
  assert.ok(await button(admin, '社区活动').isDisabled());

  await player.getByRole('link', { name: 'AI-Slop' }).click();
  await button(player, '上传原型').click();
  const second = await publish(player, 'proto-' + suffix, true);
  await player.goto('/ai-slop');
  await player.getByRole('button', { name: '开始试玩 ' + second.title }).click();
  await player.getByRole('button', { name: /控制台/ }).click();
  await player.getByLabel('你的建议').fill('Feedback');
  assert.equal(await button(player, '报告 Bug').count(), 0);
  await button(player, '提交建议').click();
  await player.getByText('建议已发送给开发者').waitFor();
  const results = await (await player.request.get('/api/games?q=' + suffix)).json();
  assert.deepEqual(results.items.map(game => game.id), [first.id]);

  await player.goto(url);
  await player.getByLabel('选择替换作品').selectOption(second.id);
  await button(player, '更换作品').click();
  await player.getByText('已提交「' + second.title + '」').waitFor();
  player.once('dialog', dialog => dialog.accept());
  await button(player, '撤回作品').click();
  await button(player, '取消报名').click();
  await button(player, '立即报名').waitFor();
  assert.ok(await player.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  admin.once('dialog', dialog => dialog.accept());
  await submit(admin, edit, 'PUT', '撤回发布');
  assert.equal((await player.request.get('/api' + url)).status(), 404);
  admin.once('dialog', dialog => dialog.accept());
  await button(admin, '删除活动').click();
  await admin.waitForURL('/admin/events');
  assert.equal((await admin.request.get(edit)).status(), 404);
  eventId = undefined;
  assert.deepEqual(errors, []);
  console.log('Event editing, visibility, registration, upload, AI-Slop feedback and jam entries passed.');
} finally {
  if (eventId) await admin.request.delete('/api/admin/events/' + eventId);
  for (const id of gameIds) await player.request.delete('/api/my-games/' + id);
  await browser.close();
}
