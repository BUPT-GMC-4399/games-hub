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
let eventId, picture;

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

async function layout(page, name) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  assert.ok(overflow <= 1, name + ' overflow ' + overflow);
  if (process.env.EVENT_SCREENSHOTS) {
    await page.evaluate(() => window.scrollTo(0,0));
    await page.screenshot({
    path: process.env.EVENT_SCREENSHOTS + '/' + name + '.png', fullPage: true, animations: 'disabled',
    });
  }
}

async function publish(page, slug, ai, target) {
  assert.equal(await page.getByRole('radio', { name: 'AI-Slop' }).isChecked(), ai);
  await page.fill('[name=title]', slug);
  await page.fill('[name=slug]', slug);
  await page.selectOption('[name=status]', 'published');
  await page.setInputFiles('[name=game_file]', {
    name: 'index.html', mimeType: 'text/html', buffer: Buffer.from('<!doctype html><h1>Jam</h1>'),
  });
  const action = target ? ai ? '投递至活动' : '发布并投递' : '发布作品';
  if (target) {
    await button(page, action).waitFor();
    await layout(page, ai ? 'community-upload' : 'jam-upload');
    if (ai) {
      const media = page.locator('[aria-labelledby="media-title"]');
      const cover = page.locator('input[name=cover_file]');
      if (process.env.EVENT_SCREENSHOTS) await media.screenshot({ path: process.env.EVENT_SCREENSHOTS + '/media.png' });
      await cover.setInputFiles({ name:'cover.png', mimeType:'image/png', buffer: Buffer.from(picture, 'base64') });
      await page.getByAltText('游戏封面预览').waitFor();
      if (process.env.EVENT_SCREENSHOTS) await media.screenshot({ path: process.env.EVENT_SCREENSHOTS + '/preview.png' });
      await button(page, '移除封面').click();
      assert.equal(await cover.evaluate(el => el.files.length),0);
      await cover.locator('..').evaluate((element,b64) => {
        const dataTransfer = new DataTransfer();
        dataTransfer.items.add(new File([Uint8Array.from(atob(b64), c=>c.charCodeAt(0))], 'cover.png', {type:'image/png'}));
        element.dispatchEvent(new DragEvent('drop', {dataTransfer, bubbles:true, cancelable:true}));
      },picture);
      await page.getByAltText('游戏封面预览').waitFor();
    }
  }
  const game = await submit(page, '/api/games', 'POST', action);
  gameIds.push(game.id);
  assert.equal(game.category === 'AI-Slop', ai);
  await page.waitForURL(url => url.pathname === (target || '/manage/games/' + game.id));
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
  await admin.getByLabel('报名开始时间').fill(local(-5));
  await admin.getByLabel('报名截止时间').fill(local(-1));
  await admin.getByLabel('活动开始时间').fill(local(-1));
  await admin.getByLabel('活动截止时间').fill(local(-2));
  assert.ok(await button(admin, '发布活动').isDisabled());
  await admin.getByLabel('活动截止时间').fill(local(2));
  ({ id: eventId } = await submit(admin, '/api/admin/events', 'POST', '保存草稿'));
  const url = '/events/' + eventId;
  const edit = '/api/admin' + url;
  assert.equal((await player.request.get('/api' + url)).status(), 404);
  await admin.getByRole('heading', { name: '编辑活动' }).waitFor();
  await admin.getByRole('textbox', { name: '活动介绍' }).fill('## Signal\n\n**限定时间** [活动规则](https://example.com)\n\n- 组队\n- 发布\n\n');
  await admin.getByRole('textbox', { name: '活动规则' }).fill('|项目|时限|\n|---|---|\n|创作|两天|');
  picture = await admin.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 800; canvas.height = 300;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#312e81'; ctx.fillRect(0,0,800,300);
    ctx.fillStyle = '#e9b949'; ctx.beginPath(); ctx.arc(400,150,95,0,Math.PI*2); ctx.fill();
    return canvas.toDataURL().split(',')[1];
  });
  async function upload(kind, label, name, mimeType, buffer) {
    const res = admin.waitForResponse(r => r.url().endsWith('/api/admin/event-assets/' + kind));
    await admin.locator('input[aria-label="' + label + '文件"]').first().setInputFiles({ name, mimeType, buffer });
    const response = await res;
    assert.ok(response.ok(), await response.text());
    const assetId = (await response.json()).id;
    await admin.waitForFunction(id => Array.from(document.querySelectorAll('textarea,img')).some(el =>
      (el.value || el.src || '').includes(id)), assetId);
    return assetId;
  }
  const banner = await upload('banner','上传头图','cover.png','image/png',Buffer.from(picture,'base64'));
  const pic = await upload('image','插入图片','entry.png','image/png',Buffer.from(picture,'base64'));
  const attachment = await upload('attachment','上传附件','rules.pdf','application/pdf',Buffer.from('%PDF-1.4'));
  assert.equal((await player.request.get('/api/event-assets/' + attachment)).status(), 404);
  const text = await admin.getByRole('textbox', { name: '活动介绍' }).inputValue();
  assert.ok(text.includes('/api/event-assets/' + pic));
  assert.ok(text.includes('/api/event-assets/' + attachment));
  await button(admin,'预览').first().click();
  await admin.getByRole('heading',{ name:'Signal' }).waitFor();
  await button(admin, '报名手动开启').click();
  await layout(admin, 'admin-desktop');
  await admin.setViewportSize({width:375,height:812});
  await layout(admin,'admin-mobile');
  await admin.setViewportSize({width:1280,height:850});
  await submit(admin, edit, 'PUT', '发布活动');

  await player.goto('/events');
  await player.getByRole('link', { name: new RegExp(title) }).click();
  await player.getByRole('heading',{ name:'Signal' }).waitFor();
  await player.locator('.event-prose table').waitFor();
  assert.ok((await player.request.get('/api/event-assets/' + banner)).ok());
  assert.match((await player.request.get('/api/event-assets/' + attachment)).headers()['content-disposition'],/attachment/);
  assert.equal((await player.request.post('/api/admin/event-assets/banner', { multipart: { file: 'bad' } })).status(),403);
  await layout(player, 'event-mobile');
  await button(player, '立即报名').click();
  await button(player, '上传并投递').click();
  const first = await publish(player, 'normal-' + suffix, false, url);
  assert.equal(first.event_tags[0].title, title);
  await player.getByText('已提交「' + first.title + '」').waitFor();
  await player.setViewportSize({width:1440,height:900});
  await layout(player,'jam-desktop');
  await admin.reload();
  await admin.locator('#participants summary').click();
  await admin.getByText('@jam' + suffix, { exact: true }).first().waitFor();
  assert.ok(await button(admin, '社区活动').isDisabled());
  await button(admin, '报名手动结束').click();
  await button(admin, '活动手动结束').click();
  await submit(admin, edit, 'PUT', '保存修改');
  assert.equal((await player.request.delete('/api' + url + '/submission')).status(),409);
  assert.equal((await player.request.put('/api' + url + '/join')).status(),409);
  const tagged = await (await player.request.get('/api/games/' + first.slug)).json();
  assert.equal(tagged.event_tags[0].id, eventId);
  assert.equal((await (await player.request.get('/api/games?tag=' + encodeURIComponent(title))).json()).total,1);
  const blocked = await player.request.post('/api/games', { multipart: {
    title:'Late', slug:'late-' + suffix, event_id:eventId, event_kind:'game_jam', status:'published',
    game_file:{name:'index.html',mimeType:'text/html',buffer:Buffer.from('<p>late</p>')},
  }});
  assert.equal(blocked.status(),409);
  assert.equal((await player.request.get('/api/games/late-' + suffix)).status(),404);
  await button(admin, '报名手动开启').click();
  await button(admin, '活动手动开启').click();
  await submit(admin, edit, 'PUT', '保存修改');

  await player.getByRole('link', { name: 'AI-Slop' }).first().click();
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
  assert.equal((await player.request.get('/api/event-assets/' + pic)).status(),404);
  const community = await admin.request.post('/api/admin/events',{ data:{
    title:'Community ' + suffix, kind:'event', rules:'', description:'',published:true,
    registration_starts_at:new Date(Date.now()-180000).toISOString(),
    registration_ends_at:new Date(Date.now()-120000).toISOString(),
    starts_at:new Date(Date.now()-60000).toISOString(), ends_at:new Date(Date.now()+3600000).toISOString(),
    registration_override:true,activity_override:null,banner_id:null
  }});
  eventId=(await community.json()).id;
  const target='/events/'+eventId;
  await player.goto(target);
  await button(player, '立即报名').click();
  await button(player, '上传并投递').click();
  await player.getByRole('radio',{name:'AI-Slop'}).check();
  const third=await publish(player,'event-'+suffix,true,target);
  assert.equal(third.event_only,true);
  assert.ok(third.cover_url);
  assert.ok(third.play_url);
  assert.equal((await player.request.get(third.play_url)).status(),200);
  assert.equal((await player.request.get(third.cover_url)).status(),200);
  await player.getByText('已提交「'+third.title+'」').waitFor();
  await layout(player,'community-desktop');
  const eventApi='/api'+target;
  assert.equal((await (await player.request.get(eventApi)).json()).submission_count,1);
  assert.equal((await player.request.put(eventApi+'/submission',{data:{game_id:first.id}})).status(),400);
  assert.equal((await player.request.get('/api/games/'+third.slug)).status(),200);
  const aiList=await (await player.request.get('/api/games?category=AI-Slop&q='+suffix)).json();
  assert.ok(!aiList.items.some(g=>g.id===third.id));
  assert.equal((await player.request.delete(eventApi+'/submission')).status(),204);
  assert.equal((await player.request.get(third.cover_url)).status(),404);
  assert.equal((await player.request.get(third.play_url)).status(),404);
  assert.equal((await player.request.get('/api/games/'+third.slug)).status(),404);
  assert.equal((await (await player.request.get('/api/my-games/'+third.id)).json()).status,'draft');
  assert.deepEqual(errors, []);
  console.log('Event editing, visibility, registration, upload, AI-Slop feedback and jam entries passed.');
} finally {
  if (eventId) await admin.request.delete('/api/admin/events/' + eventId);
  for (const id of gameIds) await player.request.delete('/api/my-games/' + id);
  await browser.close();
}
