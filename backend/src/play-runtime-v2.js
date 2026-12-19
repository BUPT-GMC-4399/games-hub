// Runs inside the opaque game frame, before game listeners. Never pass through raw keys.
(() => {
  document.currentScript?.remove();
  if (parent === window) return;
  function shortcut(event) {
    if (!event.isTrusted || event.isComposing || event.ctrlKey || event.altKey || event.metaKey) return;
    const fullscreen = event.key === 'F11' && !event.shiftKey;
    const overlay = event.code === 'Backquote' && event.shiftKey;
    if (!fullscreen && !overlay) return;
    event.stopImmediatePropagation();
    // Let the browser use its own F11 fullscreen, which does not reserve Esc for the page.
    if (overlay) event.preventDefault();
    if (event.type !== 'keydown' || event.repeat) return;
    parent.postMessage({ type: fullscreen ? 'games-hub:fullscreen' : 'games-hub:console' }, location.origin);
  }
  addEventListener('keydown', shortcut, true);
  addEventListener('keyup', shortcut, true);

  addEventListener('message', (event) => {
    if (event.source !== parent || event.origin !== location.origin ||
        event.data?.type !== 'games-hub:capture' || event.ports.length !== 1) return;
    const [port] = event.ports;
    const reply = image => {
      port.postMessage(image);
      port.close();
    };
    if (document.pointerLockElement) document.exitPointerLock();
    // Read in the next render callback, before the browser discards WebGL buffers.
    requestAnimationFrame(() => {
      try {
        let source, area = 0;
        for (const canvas of document.querySelectorAll('canvas')) {
          const rect = canvas.getBoundingClientRect();
          const visible = Math.max(0, Math.min(innerWidth, rect.right) - Math.max(0, rect.left))
            * Math.max(0, Math.min(innerHeight, rect.bottom) - Math.max(0, rect.top));
          if (visible > area && canvas.width && canvas.height && getComputedStyle(canvas).visibility === 'visible') {
            source = canvas;
            area = visible;
          }
        }
        if (!source) return reply(null);
        const { width, height } = source;
        const scale = Math.min(1, 1600 / Math.max(width, height), Math.sqrt(1e6 / (width * height)));
        const copy = document.createElement('canvas');
        copy.width = Math.max(1, Math.floor(width * scale));
        copy.height = Math.max(1, Math.floor(height * scale));
        const ctx = copy.getContext('2d');
        ctx.drawImage(source, 0, 0, copy.width, copy.height);
        if (!ctx.getImageData(0, 0, copy.width, copy.height).data.some(value => value !== 0)) return reply(null);
        copy.toBlob(reply, 'image/png');
      } catch {
        // Cross-origin textures can make a canvas unreadable.
        reply(null);
      }
    });
  });
})();
