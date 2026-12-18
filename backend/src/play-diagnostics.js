// Runs in the sandbox. Only report structured events, never console arguments or input.
(() => {
  if (parent === window) return;
  let budget = 20;
  const injectedLines = document.currentScript?.textContent.split('\n').length - 1 || 0;
  const seen = new Map();
  function report(kind, error, url, line, column) {
    if (!budget) return;
    let file, exception;
    try {
      const source = url && new URL(url);
      if (source?.origin === location.origin && source.pathname.startsWith('/play-files/')) {
        const name = source.pathname.split('/').pop();
        if (/^[\w.-]{1,80}\.(?:m?js|html?|wasm)$/i.test(name)) file = name;
        if (source.pathname === location.pathname && line > injectedLines) line -= injectedLines;
      }
    } catch { /* Inline errors may not have a URL. */ }
    try {
      const name = error instanceof Error && error.name;
      if (typeof name === 'string' && /^(?:Type|Range|Reference|Syntax|URI|Eval|Aggregate)?Error$/.test(name)) {
        exception = name;
      }
    } catch { /* Promise rejections can contain arbitrary objects. */ }
    const key = [kind, file, line, column, exception].join(':');
    const now = performance.now();
    if (now - seen.get(key) < 2000) return;
    seen.set(key, now);
    budget--;
    parent.postMessage({ type: 'games-hub:runtime', kind, exception, file, line, column }, location.origin);
  }

  // Ask for relative hardware input before the OS applies cursor acceleration.
  // Preserve explicit game options, legacy void returns and real permission failures.
  const lock = Element.prototype.requestPointerLock;
  let standardOnly = false;
  let fallbackErrors = 0;
  if (lock) {
    Element.prototype.requestPointerLock = function (...args) {
      if (args.length || standardOnly) return lock.apply(this, args);
      const fallback = (error) => {
        if (error?.name !== 'NotSupportedError') throw error;
        standardOnly = true;
        // The rejected raw request also queues a pointerlockerror event.
        fallbackErrors++;
        return lock.call(this);
      };
      try {
        const result = lock.call(this, { unadjustedMovement: true });
        return result?.catch(fallback);
      } catch (error) {
        if (error?.name !== 'NotSupportedError' && error?.name !== 'TypeError') throw error;
        standardOnly = true;
        return lock.call(this);
      }
    };
  }
  document.addEventListener('pointerlockerror', (event) => {
    if (fallbackErrors) {
      fallbackErrors--;
      event.stopImmediatePropagation();
    } else {
      report('lock_failed');
    }
  }, true);

  // A physical move can produce both events. Keep independent histories so one
  // does not mask a spike in the other. Never smooth or rescale normal motion.
  let resetAt = -Infinity;
  const samples = new Map();
  function reset() {
    samples.clear();
    resetAt = performance.now();
  }
  document.addEventListener('pointerlockchange', () => {
    fallbackErrors = 0;
    reset();
    report(document.pointerLockElement ? 'locked' : 'unlocked');
  });
  addEventListener('resize', reset);
  addEventListener('focus', reset);
  function guard(event) {
    if (!document.pointerLockElement || !event.isTrusted ||
        (event.pointerType && event.pointerType !== 'mouse')) return;
    const { movementX: x, movementY: y, timeStamp: time, type } = event;
    const size = Math.max(Math.abs(x), Math.abs(y));
    if (size === 0) return;
    const prev = samples.get(type);
    const recent = prev && time - prev.time < 40;
    // Cursor warps on lock/resize, or an isolated jump followed by its inverse.
    const inverse = recent && prev.skipped && Math.hypot(x + prev.x, y + prev.y) < prev.size * 0.1;
    const jump = inverse || (size >= 256 && (!prev ? time - resetAt < 100 :
      recent && size > prev.size * 8));
    samples.set(type, { x, y, size, time, skipped: jump });
    if (jump || !Number.isFinite(size)) {
      event.stopImmediatePropagation();
      report('movement_spike');
    }
  }
  addEventListener('pointermove', guard, true);
  addEventListener('mousemove', guard, true);

  addEventListener('error', event => {
    if (event instanceof ErrorEvent) {
      report('script_error', event.error, event.filename, event.lineno, event.colno);
    } else if (event.target instanceof HTMLElement) {
      report('resource_error', null, event.target.src || event.target.href);
    }
  }, true);
  addEventListener('unhandledrejection', event => report('rejection', event.reason));
  for (const method of ['warn', 'error']) {
    const original = console[method];
    console[method] = function (...args) {
      original.apply(console, args);
      report('console_' + method, args[0]);
    };
  }
  report('started');
})();
