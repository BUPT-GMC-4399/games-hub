import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../src/components/voice-processor.js', import.meta.url), 'utf8');

function setup(sampleRate) {
  const frames = [];
  let processor;
  const context = {
    sampleRate, currentFrame: 0, currentTime: 0,
    AudioWorkletProcessor: class {
      port = { postMessage: ({ pcm }) => frames.push(new Int16Array(pcm.slice(0))) };
    },
    registerProcessor: (_, Processor) => { processor = new Processor({ processorOptions: { maxPeers: 7 } }); },
  };
  runInNewContext(source, context);
  const send = (data) => processor.port.onmessage({ data: { time: context.currentTime, ...data } });
  function render(samples, value = 0) {
    const output = new Float32Array(samples);
    for (let i = 0; i < samples; i += 128) {
      const block = output.subarray(i, i + 128);
      processor.process([[new Float32Array(block.length).fill(value)]], [[block]]);
      context.currentFrame += block.length;
      context.currentTime = context.currentFrame / sampleRate;
    }
    return output;
  }
  return { send, render, frames };
}

for (const sampleRate of [16000, 44100, 48000, 96000]) {
  test(`voice capture, gate and playback at ${sampleRate} Hz`, () => {
    const { send, render, frames } = setup(sampleRate);
    send({ type: 'gate', enabled: true });
    render(123, -1);
    send({ type: 'gate', enabled: false });
    render(sampleRate, 1);
    assert.equal(frames.length, 0);
    send({ type: 'gate', enabled: true });
    assert.ok(render(sampleRate, 0.5).every(v => v === 0));
    assert.equal(frames.length, 50);
    for (const frame of frames) {
      assert.equal(frame.byteLength, 640);
      assert.ok(frame.every(v => v === 16384));
    }

    for (const pcm of frames.slice(0, 3)) send({ id: 'guest', pcm, gain: 0.5 });
    assert.ok(render(sampleRate * 0.04).every(v => v === 0));
    assert.ok(render(sampleRate * 0.06, 0).every(v => v === 0.25));
    assert.ok(render(128, 0).every(v => v === 0));
  });

  test(`capture alongside seven speakers with jitter at ${sampleRate} Hz`, () => {
    const { send, render, frames } = setup(sampleRate);
    const pcm = new Int16Array(320).fill(4096);
    send({ type: 'gate', enabled: true });
    // Half the senders deliver a pair every 40 ms, the rest every 20 ms.
    for (let tick = 0; tick < 50; tick++) {
      for (let id = 1; id <= 7; id++) {
        const count = id % 2 ? 1 : tick % 2 ? 0 : 2;
        for (let n = 0; n < count; n++) send({ id, pcm, gain: id / 8 });
      }
      const block = render(sampleRate / 50, -0.5);
      assert.ok(block.every(v => v === (tick < 2 ? 0 : 28 / 64)));
    }
    assert.equal(frames.length, 50);
    assert.ok(frames.every(frame => frame.every(v => v === -16383)));
    assert.ok(render(sampleRate * 0.04).every(v => v === 28 / 64));
    assert.ok(render(128).every(v => v === 0));
  });
}

test('coincident peaks are limited, quiet speech recovers and mic samples are independent', () => {
  const { send, render, frames } = setup(16000);
  const pcm = Int16Array.from({ length: 320 }, (_, i) => [32767, 16384, -32768, -16384][i % 4]);
  send({ type: 'gate', enabled: true });
  for (let id = 1; id <= 7; id++) send({ id, pcm, gain: 1 });
  render(640);
  const mixed = render(320, 0.5);
  assert.ok(mixed.every(v => Math.abs(v) <= 1));
  assert.ok(mixed[0] > 0.99 && mixed[2] < -0.99);
  assert.ok(mixed[1] > 0.49 && mixed[1] < 0.51);
  assert.ok(frames[2].every(v => v === 16384));
  render(1600);
  send({ id: 7, pcm: new Int16Array(320).fill(8192), gain: 1 });
  render(640);
  assert.ok(render(320).every(v => v === 0.25));
});

test('a burst drops only that speaker’s oldest packets and never replays a late frame', () => {
  const { send, render } = setup(16000);
  render(3200);
  const frame = value => new Int16Array(320).fill(value);
  send({ id: 1, pcm: frame(8192), gain: 1 });
  send({ id: 2, pcm: frame(8192), gain: 1, time: 0 });
  for (let i = 1; i <= 20; i++) send({ id: 3, pcm: frame(i * 512), gain: 1 });
  render(640);
  for (let i = 15; i <= 20; i++) {
    assert.ok(render(320).every(v => v === i / 64 + (i === 15 ? 0.25 : 0)));
  }
  assert.ok(render(128).every(v => v === 0));
});

test('replacement, mute and suspend discard queued audio without changing mic consent', () => {
  const { send, render, frames } = setup(16000);
  const pcm = new Int16Array(320).fill(2048);
  send({ type: 'gate', enabled: true });
  send({ id: 'left', pcm, gain: 1 });
  render(128, 1);
  for (let id = 1; id <= 7; id++) send({ id, pcm, gain: 1 });
  send({ id: 7, pcm, gain: 0 });
  assert.ok(render(640).every(v => v === 0));
  assert.ok(render(128).every(v => v === 6 / 16));
  send({ type: 'flush' });
  assert.ok(render(320, 0.5).every(v => v === 0));
  assert.ok(frames.at(-1).every(v => v === 16384));
  send({ type: 'gate', enabled: false });
  send({ type: 'flush' });
  render(640, 1);
  assert.equal(frames.length, 3);
});
