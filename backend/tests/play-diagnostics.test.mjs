import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const runtime = readFileSync(new URL('../src/play-diagnostics.js', import.meta.url), 'utf8');

function sandbox(requestPointerLock) {
  const handlers = {};
  const logs = [];
  const addEventListener = (type, handler) => { handlers[type] = handler; };
  const document = { addEventListener, pointerLockElement: null };
  class Element {}
  Element.prototype.requestPointerLock = requestPointerLock;
  const context = {
    Element, document, addEventListener, window: {}, location: new URL('https://example.test/play-files/r2-demo/index.html'),
    parent: { postMessage: data => logs.push(data) }, performance: { now: () => 100 },
    console: { error() {}, warn() {} }, ErrorEvent: class {}, URL,
  };
  runInNewContext(runtime, context);
  function move(type, timeStamp, movementX, movementY = 0, pointerType = 'mouse') {
    let dropped = false;
    handlers[type]({ type, isTrusted: true, timeStamp, movementX, movementY, pointerType,
      stopImmediatePropagation() { dropped = true; } });
    return dropped;
  }
  return { ...context, handlers, logs, move, canvas: new Element() };
}

test('both locked mouse streams reject a warp and its inverse but keep a fast turn', () => {
  const { document, canvas, handlers, move, logs } = sandbox();
  assert.equal(move('mousemove', 100, 900), false);
  document.pointerLockElement = canvas;
  handlers.pointerlockchange();
  for (const type of ['pointermove', 'mousemove']) {
    assert.equal(move(type, 102, 500), true);
    assert.equal(move(type, 105, 1, 2), false);
    assert.equal(move(type, 108, 0, 480), true);
    assert.equal(move(type, 110, 0, -475), true);
    assert.equal(move(type, 114, 80), false);
    assert.equal(move(type, 119, 320), false);
    assert.equal(move(type, 123, 400), false);
  }
  assert.equal(logs.filter(log => log.kind === 'movement_spike').length, 1);
  handlers.resize();
  assert.equal(move('pointermove', 124, 1000, 0, 'touch'), false);
  assert.equal(move('pointermove', 125, 900), true);
  document.pointerLockElement = null;
  handlers.pointerlockchange();
  assert.equal(move('mousemove', 130, -900), false);
});

test('unsupported raw input falls back once and explicit options pass through', async () => {
  const calls = [];
  const { canvas, handlers } = sandbox(options => {
    calls.push(options?.unadjustedMovement);
    if (options?.unadjustedMovement) return Promise.reject({ name: 'NotSupportedError' });
  });
  await canvas.requestPointerLock();
  let suppressed = false;
  handlers.pointerlockerror({ stopImmediatePropagation() { suppressed = true; } });
  assert.equal(suppressed, true);
  assert.equal(canvas.requestPointerLock(), undefined);
  canvas.requestPointerLock({ unadjustedMovement: false });
  assert.deepEqual(calls, [true, undefined, undefined, false]);
});

test('permission errors propagate without retrying', async () => {
  let calls = 0;
  const { canvas } = sandbox(() => {
    calls++;
    return Promise.reject(new Error('denied'));
  });
  await assert.rejects(canvas.requestPointerLock(), /denied/);
  assert.equal(calls, 1);
});

test('diagnostics omit arbitrary text, query strings and console arguments', () => {
  const { logs, handlers, console, ErrorEvent } = sandbox();
  console.warn('private', { id: 123 });
  handlers.error(Object.assign(new ErrorEvent(), {
    message: 'private', filename: 'https://example.test/play-files/r2-demo/a.js?private', lineno: 5,
  }));
  assert.equal(logs.at(-1).file, 'a.js');
  assert.equal(logs.at(-1).line, 5);
  assert.doesNotMatch(JSON.stringify(logs), /private|123/);
});
