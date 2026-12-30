import assert from 'node:assert/strict';
import { api } from '../src/api.ts';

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
function save(key, name, bytes, edit = false) {
  const form = new FormData();
  form.set(key, data.slice(0, bytes), name);
  const progress = () => {};
  return edit ? api.updateMyGame('fixture', form, progress) : api.uploadGame(form, progress);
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
console.log('Upload validation and HTML gzip boundaries passed.');
