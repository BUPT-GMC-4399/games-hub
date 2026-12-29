import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';

// Synthetic media and a ZIP with a minimal binary XML header. Never install the sample.
const apk = Buffer.from('UEsDBBQAAAAAAAAAIQAkQTNIDAAAAAwAAAATAAAAQW5kcm9pZE1hbmlmZXN0LnhtbAMACAAMAAAAAAAAAFBLAQIUABQAAAAAAAAAIQAkQTNIDAAAAAwAAAATAAAAAAAAAAAAAACAAQAAAABBbmRyb2lkTWFuaWZlc3QueG1sUEsFBgAAAAABAAEAQQAAAD0AAAAAAA==','base64');
const generate = (...args) => execFileSync(process.env.FFMPEG_BIN || 'ffmpeg', [
  '-v','error','-f','lavfi','-i','testsrc2=size=640x360:rate=12',...args,'pipe:1',
],{windowsHide:true, maxBuffer:4*1024*1024});

export async function exerciseShowcase({browser,baseURL,page,api,patch,play,edit,game,html,file,exe}) {
  const png = generate('-frames:v','1','-c:v','png','-f','image2pipe');
  const movie = generate('-t','3','-an','-c:v','libx264','-movflags','frag_keyframe+empty_moov','-f','mp4');
  const guest = await browser.newContext({baseURL});
  const url = asset => '/api/showcase/' + game.id + '/' + asset.file;
  const narrow = async () => assert.ok(await page.evaluate(() =>
    document.documentElement.scrollWidth <= innerWidth && window.lockRequests === 0 && !document.pointerLockElement));
  const submit = async () => {
    const saved = page.waitForResponse(r => r.url() === baseURL + edit && r.request().method() === 'PATCH');
    await page.locator('form:has([name=android_file]) button[type=submit]').click();
    const res = await saved;
    assert.ok(res.ok(), await res.text());
    return res.json();
  };
  try {
    await page.goto('/manage/games/' + game.id);
    await page.getByText('版本与运行要求（可选）').click();
    await page.fill('[name=release_version]', '1.0 RC');
    await page.fill('[name=release_notes]', '演示更新内容');
    await page.fill('[name=requirements]', '支持三种平台');
    await page.setInputFiles('[name=android_file]',file(apk,'demo.apk'));
    await page.setInputFiles('[name=trailer_file]',file(movie,'trailer.mp4'));
    await page.setInputFiles('input[multiple]',[file(png,'one.png'),file(png,'two.png')]);
    await page.getByText('取消添加').first().waitFor();
    await narrow();
    const published = await submit();
    assert.equal(published.play_url,game.play_url);
    assert.equal(published.windows_entry_file,game.windows_entry_file);
    const {android,trailer,screenshots} = published.showcase;
    assert.equal(screenshots.length,2);
    assert.equal(android.sha256,createHash('sha256').update(apk).digest('hex'));
    assert.equal((await guest.request.get(url(android))).status(),401);
    assert.equal((await api.get(url(android))).headers()['x-content-type-options'],'nosniff');
    const listing=await (await api.get('/api/games?q='+encodeURIComponent(game.title))).json();
    assert.equal(listing.items.find(item=>item.id===game.id)?.has_android,true);
    assert.deepEqual(await (await guest.request.get(url(screenshots[0]))).body(),png);
    const seek = await guest.request.get(url(trailer),{headers:{Range:'bytes=42-106'}});
    assert.equal(seek.status(),206);
    assert.equal(seek.headers()['content-range'],'bytes 42-106/'+movie.length);
    assert.deepEqual(await seek.body(),movie.subarray(42,107));
    assert.equal((await api.get(url(trailer),{headers:{Range:'bytes='+movie.length+'-'}})).status(),416);
    await page.goto(play);
    await page.getByText('版本 1.0 RC').waitFor();
    await page.getByText('演示更新内容').waitFor();
    await page.getByText('支持三种平台').waitFor();
    const gallery=page.getByRole('region',{name:'游戏影像'});
    await page.getByRole('button',{name:'预告片与截图'}).click();
    assert.equal(await gallery.evaluate(el=>el===document.activeElement),true);
    await gallery.locator('video').evaluate(async player => {
      await player.play();
      player.currentTime=1.4;
    });
    await page.waitForFunction(() => document.querySelector('video')?.currentTime > 1.5);
    await gallery.getByRole('button',{name:'下一项'}).click();
    await gallery.getByRole('button',{name:'放大查看宣传图'}).click();
    await page.getByRole('button',{name:'关闭大图'}).click();
    await gallery.getByRole('button',{name:'查看宣传图 2'}).click();
    await narrow();
    const button = page.getByRole('button',{name:/下载 Android 版/});
    await button.click();
    assert.equal(await page.getByRole('dialog').locator('code').textContent(),android.sha256);
    const incoming = page.waitForEvent('download');
    await page.getByRole('link',{name:'下载 APK'}).click();
    const downloaded = await incoming;
    assert.deepEqual(await readFile(await downloaded.path()),apk);
    await downloaded.delete();
    await page.setViewportSize({width:1280,height:900});
    await narrow();
    if (process.env.SHOWCASE_PREVIEW) {
      await gallery.screenshot({path:process.env.SHOWCASE_PREVIEW});
    }
    for (const multipart of [
      {android_file:file(png,'bogus.apk')}, {trailer_file:file(png,'bad.mp4')},
      {screenshot_file:file(movie,'fake.jpg')}, {remove_android:'true',android_file:file(apk,'app.apk')},
      {release_version:'X'.repeat(41)},
    ]) assert.equal((await api.patch(edit,{multipart})).status(),400);
    await patch({status:'draft'});
    assert.equal((await guest.request.get(url(trailer))).status(),404);
    assert.equal((await api.get(url(android))).status(),404);
    assert.equal((await api.get(url(trailer))).status(),200);
    const native=await patch({status:'published',game_file:file(exe),remove_windows:'true'});
    assert.equal(native.kind,'windows_exe');
    assert.deepEqual(native.showcase,published.showcase);
    await page.goto(play);
    await button.waitFor();
    const back=await patch({game_file:html,windows_file:file(exe),android_file:file(apk,'v2.apk')});
    assert.equal(back.windows_entry_file,game.windows_entry_file);
    assert.ok(back.play_url);
    assert.equal(back.showcase.release_version,'1.0 RC');
    assert.equal((await api.get(url(android))).status(),404);
    assert.equal((await api.get(url(back.showcase.android))).status(),200);
    await page.goto('/manage/games/' + game.id);
    for (const name of ['remove_android','remove_trailer']) await page.check('[name='+name+']');
    await page.getByRole('button',{name:/宣传图 1 移除/}).click();
    const updated=await submit();
    assert.equal(updated.has_android,false);
    assert.deepEqual(updated.showcase,{...published.showcase,android:null,trailer:null,screenshots:[screenshots[1]]});
    for(const asset of [trailer,screenshots[0],back.showcase.android])
      assert.equal((await api.get(url(asset))).status(),404);
    assert.equal((await api.get(url(screenshots[1]))).status(),200);
    await narrow();
    console.log('APK, media playback, seek, screenshots, draft, replacement and removal passed.');
  } finally {
    await guest.close();
  }
}
