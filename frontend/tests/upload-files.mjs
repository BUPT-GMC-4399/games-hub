import assert from 'node:assert/strict';
import { api } from '../src/api.ts';
import { readFileSync } from 'node:fs';
const limits = JSON.parse(readFileSync(new URL('../../backend/upload-limits.json', import.meta.url), 'utf8'));

// Inspect the outgoing multipart fields without sending the synthetic files.
globalThis.XMLHttpRequest = class {
  upload = {};
  open(method) { this.method = method; }
  send(form) {
    this.status = 200;
    this.response = { method: this.method, form };
    this.onload();
  }
};

const MiB = 1024 ** 2;
const chunk = new Blob([new Uint8Array(MiB)]);
const data = new Blob(Array(121).fill(chunk));
function save(key, name, bytes, edit = false, policy = limits) {
  const form = new FormData();
  form.set(key, data.slice(0, bytes), name);
  const progress = () => {};
  return edit ? api.updateMyGame('fixture', form, policy, progress) : api.uploadGame(form, policy, progress);
}

// Larger HTML must bypass gzip to avoid the server's decompression safeguard.
for (const [bytes, gzip] of [
  [256 * 1024 - 1, false], [256 * 1024, true], [120 * MiB, true], [120 * MiB + 1, false],
]) {
  const { method, form } = await save('game_file', 'game.HTML', bytes);
  assert.equal(method, 'POST');
  assert.equal(form.has('game_html_gzip'), gzip);
  assert.equal(form.has('game_file'), !gzip);
  if (!gzip) assert.equal(form.get('game_file').size, bytes);
}

for (const [key, name, bytes] of [
  ['game_file', 'game.zip', 81 * MiB], ['game_file', 'game.exe', 81 * MiB],
  ['windows_file', 'win.EXE', 81 * MiB], ['cover_file', 'cover.gif', 6 * MiB],
]) {
  const { method, form } = await save(key, name, bytes, true);
  assert.equal(method, 'PATCH');
  assert.equal(form.get(key).size, bytes);
  await assert.rejects(save(key, name, 0), /不能为空/);
  await assert.rejects(save(key, 'invalid.txt', 1), /请选择/);
}

for (const [key, name, max] of [
  ['android_file', 'game.apk', 80], ['trailer_file', 'clip.mp4', 80], ['screenshot_file', 'shot.png', 5],
]) {
  await save(key, name, max * MiB);
  await assert.rejects(save(key, name, max * MiB + 1), /MiB/);
}
const custom = { ...limits, zip_mib: 3, exe_mib: 2, html_mib: 4, cover_mib: 1 };
for (const [key, name, max] of [
  ['game_file', 'demo.zip', 3], ['game_file', 'demo.exe', 2], ['windows_file', 'demo.exe', 2],
  ['game_file', 'game.html', 4], ['cover_file', 'cover.png', 1],
]) {
  await save(key, name, max * MiB, true, custom);
  await assert.rejects(save(key, name, max * MiB + 1, false, custom), /MiB/);
}
console.log('Upload validation and HTML gzip boundaries passed.');
