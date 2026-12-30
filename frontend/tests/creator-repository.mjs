// Run after building: npm run test:repository -- ../targets/frontend
// All requests are intercepted. No GitHub account, database or running service is needed.
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { readFileSync } from 'node:fs';
const limits = JSON.parse(readFileSync(new URL('../../backend/upload-limits.json', import.meta.url), 'utf8'));
import { chromium } from 'playwright-core';

const dist = resolve(process.argv[2] || 'dist');
const origin = 'https://hub.test';
const repoPath = '/api/github/game-repository';
const repoName = 'sample-org/creator';
const game = {
  id: '00000000-0000-4000-8000-000000000001', slug: 'demo', title: '示例作品',
  status: 'draft', category: 'arcade', space_tags: ['normal'], tags: [], updated_at: 'draft',
};
const edit = '/api/my-games/' + game.id;
const release = edit + '/github-release';
const releaseUrl = 'https://github.com/' + repoName + '/releases/tag/demo-v2';
const inactive = { status: 'inactive', release_url: null, can_rollback: false };
let state = inactive;
let repo;
let rollbacks = 0;
const errors = [], uploads = [];

const channel = process.env.PLAYWRIGHT_CHANNEL || (process.platform === 'win32' ? 'msedge' : undefined);
const browser = await chromium.launch({ channel, headless: true });
try {
  const page = await browser.newPage({ serviceWorkers: 'block', viewport: { width: 375, height: 850 } });
  await page.clock.install();
  page.setDefaultTimeout(8000);
  page.on('pageerror', err => errors.push(err.message));
  await page.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin) return route.abort();
    const path = url.pathname;
    const method = request.method();
    const json = data => route.fulfill({ json: data });
    if (path === '/manage/games/' + game.id || path === '/settings') return route.fulfill({ path: resolve(dist, 'index.html') });
    if (/^\/assets\/[\w.-]+\.(js|css|png|webp)$/.test(path)) return route.fulfill({ path: resolve(dist, path.slice(1)) });
    if (path === '/api/upload-limits') return json(limits);
    if (path === edit + '/org-source') return json({ organization: 'sample-org', can_create: false, repository: null, source: null });
    if (path === '/api/auth/config') return json({ github_enabled: true });
    if (path === '/api/auth/password') return json({ has_password: true });
    if (path === '/api/auth/mcp-tokens') return json([]);
    if (path === '/api/auth/me') return json({ user: {
      id: 'creator', username: 'creator', display_name: '作者', avatar_hue: 200, bio: '',
      github_login: repo?.status === 'unlinked' ? null : 'creator-on-github',
    } });
    if (path === repoPath && method === 'GET') return repo ? json(repo) : route.fulfill({ status: 503 });
    if (path === release && method === 'GET') return json(state);
    if (path === edit && method === 'GET') return json(game);
    if (path === edit && method === 'PATCH') {
      const body = request.postData();
      uploads.push(body);
      if (body.includes('name="status"\r\n\r\npublished')) {
        Object.assign(game, { status: 'published', updated_at: 'v2', kind: 'single_html' });
        state = { ...inactive, status: 'pending', can_rollback: true };
      }
      return json(game);
    }
    if (path === edit + '/rollback' && method === 'POST') {
      rollbacks++;
      Object.assign(game, { updated_at: 'v1' });
      state = { ...inactive, status: 'pending' };
      return route.fulfill({ status: 204 });
    }
    // No manual repository writes, asset lookup or release import requests are valid.
    errors.push(method + ' ' + path);
    return route.fulfill({ status: 404 });
  });

  const button = name => page.getByRole('button', { name, exact: true });
  const text = name => page.getByText(name, { exact: true }).waitFor();
  const file = name => ({ name, mimeType: 'application/octet-stream', buffer: Buffer.from('fixture') });
  const releaseLink = page.getByRole('link', { name: '查看 Release' });
  const panel = page.getByRole('region', { name: 'GitHub Release' });
  async function open(status, label, full_name = null) {
    repo = { status, full_name, available: status === 'ready' };
    await page.goto(origin + '/manage/games/' + game.id);
    await panel.getByText(label).waitFor();
    assert.equal(await panel.locator('input,select,button').count(), 0);
    assert.equal(await releaseLink.count(), 0);
  }

  for (const [status, label] of [['unlinked', '未绑定 GitHub'], ['disabled', '站点未启用自动发布']]) {
    await open(status, label);
    if (status === 'unlinked') {
      assert.equal(await page.getByRole('link', { name: '前往个人配置' }).getAttribute('href'), '/settings#github-settings');
    }
    await page.setInputFiles('[name=game_file]', file('index.html'));
    await button('保存草稿').click();
    await text('草稿已保存');
  }
  assert.equal(uploads.length, 2);
  assert.ok(uploads.every(body => body.includes('index.html')));
  await open('ineligible', '暂不符合仓库分配条件');
  await open('conflict', /维护权限已被收回.*管理员确认/);
  await open('failed', /仓库暂不可用/);
  await open('expired', /维护邀请已失效/, repoName);
  await open('pending', '正在分配个人作品仓库');
  repo = { status: 'invited', full_name: repoName, available: false };
  await page.clock.fastForward(2500);
  await panel.getByText(/接受邀请以获得维护权限.*自动发布/).waitFor();
  assert.equal(await page.getByRole('link', { name: repoName }).getAttribute('href'), 'https://github.com/' + repoName);
  await text('当前无需同步');

  const notice = page.getByText(/网页包、EXE 和 APK.*组织私有仓库.*仅组织成员可查看.*解绑或下架不会删除/);
  assert.equal(await notice.count(), 0);
  await page.selectOption('[name=status]', 'published');
  await notice.waitFor();
  await button('里空间 · Restricted').click();
  assert.equal(await notice.count(), 0);
  await button('表空间 · Normal').click();
  await page.setInputFiles('[name=game_file]', file('index.html'));
  await page.setInputFiles('[name=windows_file]', file('game.exe'));
  await page.setInputFiles('[name=android_file]', file('game.apk'));
  await notice.waitFor();
  await button('发布作品').click();
  await text('等待自动发布');
  assert.ok(['index.html', 'game.exe', 'game.apk'].every(name => uploads.at(-1).includes(name)));
  assert.equal(await releaseLink.count(), 0);
  state = { ...state, status: 'retrying' };
  await page.clock.fastForward(2500);
  await text('正在自动重试');
  state = { ...state, status: 'published', release_url: releaseUrl };
  await page.clock.fastForward(4500);
  await text('已同步至组织私有仓库');
  // A pending invitation governs maintenance rights, not automatic release delivery.
  assert.equal(await releaseLink.getAttribute('href'), releaseUrl);
  assert.equal(await panel.locator('input,select').count(), 0);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));

  await page.setViewportSize({ width: 1280, height: 900 });
  repo = { status: 'restricted', full_name: null, available: false };
  state = { ...state, release_url: null };
  await page.reload();
  await text('已同步至组织私有仓库');
  await panel.getByText(/仅组织成员可查看和维护私有仓库/).waitFor();
  assert.equal(await panel.getByRole('link').count(), 0);
  await button('回滚上一版').waitFor();
  await page.selectOption('[name=status]', 'draft');
  await page.getByText(/转为草稿或移入里空间不会删除私有仓库/).waitFor();
  repo = null; // An unavailable repository status must not block local rollback.
  await page.reload();
  page.once('dialog', dialog => dialog.accept());
  await button('回滚上一版').click();
  await text('等待自动发布');
  assert.equal(rollbacks, 1);
  assert.equal(await button('回滚上一版').count(), 0);
  assert.equal(await releaseLink.count(), 0);
  repo = { status: 'ready', full_name: repoName, available: true };
  await page.goto(origin + '/settings');
  await page.getByText(/组织私有仓库.*仅组织成员可查看和维护.*解绑会停止后续同步.*站内作品保持原有发布状态/).waitFor();
  assert.deepEqual(errors, []);
  console.log('Private GitHub release status, organization access, maintenance invitation, local uploads and rollback passed.');
} finally {
  await browser.close();
}
