import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../src/components/voice-processor.js', import.meta.url), 'utf8');

for (const sampleRate of [16000, 44100, 48000, 96000]) {
  test(`voice capture, gate and playback at ${sampleRate} Hz`, () => {
    const frames = [];
    let processor;
    const context = {
      sampleRate, currentFrame: 0, currentTime: 0,
      AudioWorkletProcessor: class {
        port = { postMessage: ({ pcm }) => frames.push(new Int16Array(pcm.slice(0))) };
      },
      registerProcessor: (_, Processor) => { processor = new Processor(); },
    };
    runInNewContext(source, context);
    const send = (data) => processor.port.onmessage({ data });
    function render(samples, value) {
      const output = new Float32Array(samples);
      for (let i = 0; i < samples; i += 128) {
        const block = output.subarray(i, i + 128);
        processor.process([[new Float32Array(block.length).fill(value)]], [[block]]);
        context.currentFrame += block.length;
      }
      return output;
    }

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
    context.currentFrame += sampleRate * 0.04;
    assert.ok(render(sampleRate * 0.06, 0).every(v => v === 0.25));
    assert.ok(render(128, 0).every(v => v === 0));
  });
}
