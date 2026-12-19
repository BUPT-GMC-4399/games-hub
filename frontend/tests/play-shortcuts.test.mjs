import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const runtimeSource = readFileSync(
  new URL('../../backend/src/play-runtime.js', import.meta.url),
  'utf8',
);

function createRuntimeHarness() {
  const listeners = { window: [], document: [] };
  const messages = [];
  let pointerLockElement = null;
  let focused = true;

  const doc = {
    currentScript: { remove() {} },
    get pointerLockElement() { return pointerLockElement; },
    hasFocus: () => focused,
    addEventListener(type, fn, capture = false) {
      listeners.document.push({ type, fn, capture: Boolean(capture) });
    },
    querySelectorAll: () => [],
    querySelector: () => null,
  };

  const context = {
    window: null,
    parent: { postMessage: (msg, origin) => messages.push({ msg: structuredClone(msg), origin }) },
    location: { origin: 'https://games.example' },
    document: doc,
    addEventListener(type, fn, capture = false) {
      listeners.window.push({ type, fn, capture: Boolean(capture) });
    },
    setTimeout,
  };
  context.window = context;
  runInNewContext(runtimeSource, context);

  function dispatchKey(overrides) {
    let prevented = false;
    let stopped = false;
    const event = {
      type: 'keydown',
      isTrusted: true,
      isComposing: false,
      repeat: false,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      shiftKey: false,
      key: '',
      code: '',
      target: { tagName: 'CANVAS', matches: () => false },
      preventDefault() { prevented = true; },
      stopImmediatePropagation() { stopped = true; },
      ...overrides,
    };
    for (const { type, fn, capture } of listeners.window) {
      if (type === event.type && capture && !stopped) fn(event);
    }
    for (const { type, fn, capture } of listeners.window) {
      if (type === event.type && !capture && !stopped) fn(event);
    }
    return { prevented, stopped };
  }

  function emitWindow(type) {
    for (const { type: t, fn } of listeners.window) {
      if (t === type) fn({});
    }
  }

  function setPointerLock(el, isFocused = focused) {
    pointerLockElement = el;
    focused = isFocused;
    for (const { type, fn } of listeners.document) {
      if (type === 'pointerlockchange') fn({});
    }
  }

  return { dispatchKey, emitWindow, setPointerLock, messages };
}

test('play-runtime blocks disruptive browser shortcuts during gameplay without stopping propagation', () => {
  const { dispatchKey } = createRuntimeHarness();

  // Ctrl+W (crouch + move forward), Ctrl+A/S/D/R/F/P/Tab, Alt+ArrowLeft, F5
  for (const combo of [
    { ctrlKey: true, key: 'w', code: 'KeyW' },
    { ctrlKey: true, key: 'a', code: 'KeyA' },
    { ctrlKey: true, key: 's', code: 'KeyS' },
    { ctrlKey: true, key: 'd', code: 'KeyD' },
    { ctrlKey: true, key: 'r', code: 'KeyR' },
    { ctrlKey: true, key: 'f', code: 'KeyF' },
    { ctrlKey: true, key: 'Tab', code: 'Tab' },
    { ctrlKey: true, shiftKey: true, key: 'W', code: 'KeyW' },
    { altKey: true, key: 'ArrowLeft', code: 'ArrowLeft' },
    { key: 'F5', code: 'F5' },
    { key: 'Tab', code: 'Tab' },
  ]) {
    const res = dispatchKey(combo);
    assert.equal(res.prevented, true, `expected preventDefault for ${JSON.stringify(combo)}`);
    assert.equal(res.stopped, false, `must not stop game listener propagation for ${JSON.stringify(combo)}`);
  }

  // DevTools (Ctrl+Shift+I, F12), copy/paste (Ctrl+C/V), normal movement keys remain untouched.
  for (const combo of [
    { ctrlKey: true, shiftKey: true, key: 'I', code: 'KeyI' },
    { key: 'F12', code: 'F12' },
    { ctrlKey: true, key: 'c', code: 'KeyC' },
    { ctrlKey: true, key: 'v', code: 'KeyV' },
    { key: 'w', code: 'KeyW' },
    { key: 'Escape', code: 'Escape' },
  ]) {
    const res = dispatchKey(combo);
    assert.equal(res.prevented, false, `must not block ${JSON.stringify(combo)}`);
  }

  // Editable targets (inputs/textareas) must keep browser shortcuts working.
  const inputEvent = dispatchKey({
    ctrlKey: true,
    key: 'a',
    code: 'KeyA',
    target: { matches: (sel) => sel.includes('input') },
  });
  assert.equal(inputEvent.prevented, false);

  // Untrusted synthetic events must not be blocked.
  const synthetic = dispatchKey({
    isTrusted: false,
    ctrlKey: true,
    key: 'w',
    code: 'KeyW',
  });
  assert.equal(synthetic.prevented, false);
});

test('play-runtime notifies parent focus transitions cleanly without leaking raw keys', () => {
  const { emitWindow, setPointerLock, messages } = createRuntimeHarness();

  emitWindow('focus');
  emitWindow('pointerdown'); // duplicate active=true should dedupe
  assert.deepEqual(messages, [{ msg: { type: 'games-hub:focus', active: true }, origin: 'https://games.example' }]);

  setPointerLock({}, false);
  emitWindow('blur'); // pointer lock still active -> stays active
  assert.equal(messages.length, 1);

  setPointerLock(null, false);
  assert.deepEqual(messages.at(-1), { msg: { type: 'games-hub:focus', active: false }, origin: 'https://games.example' });
});
