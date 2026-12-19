// Runs inside the opaque game frame, before game listeners. Never pass through raw keys.
(() => {
  document.currentScript?.remove();
  if (parent === window) return;
  let pending;
  function shortcut(event) {
    if (!event.isTrusted || event.isComposing || event.ctrlKey || event.altKey || event.metaKey) return;
    const fullscreen = event.key === 'F11' && !event.shiftKey;
    const overlay = event.code === 'Backquote' && event.shiftKey;
    if (!fullscreen && !overlay) return;
    event.stopImmediatePropagation();
    // Let the browser use its own F11 fullscreen, which does not reserve Esc for the page.
    if (overlay) event.preventDefault();
    if (event.type !== 'keydown' || event.repeat) return;
    if (overlay) {
      // Freeze before opening the dialog can blur or pause the game.
      const shot = pending = snapshot();
      setTimeout(() => { if (pending === shot) pending = null; }, 2000);
    }
    parent.postMessage({ type: fullscreen ? 'games-hub:fullscreen' : 'games-hub:console' }, location.origin);
  }
  addEventListener('keydown', shortcut, true);
  addEventListener('keyup', shortcut, true);

  // Prevent disruptive browser shortcuts while gameplay is focused without
  // stopping propagation so the game still receives Ctrl+W / Ctrl+A / Tab etc.
  const ctrlBlocked = new Set([
    'KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyR', 'KeyT', 'KeyN',
    'KeyF', 'KeyG', 'KeyH', 'KeyJ', 'KeyK', 'KeyL', 'KeyO', 'KeyP', 'KeyU',
    'Tab', 'Equal', 'Minus', 'Digit0', 'NumpadAdd', 'NumpadSubtract', 'Numpad0',
  ]);
  const ctrlShiftBlocked = new Set(['KeyW', 'KeyT', 'KeyN', 'KeyR']);
  const altBlocked = new Set(['ArrowLeft', 'ArrowRight', 'Home']);
  const plainBlocked = new Set(['F1', 'F3', 'F5', 'F6', 'F7', 'Tab']);
  function isEditable(target) {
    return !!target && (target.isContentEditable ||
      (typeof target.matches === 'function' && target.matches('input, textarea, select')));
  }
  function blockBrowserShortcut(event) {
    if (!event.isTrusted || event.isComposing || isEditable(event.target)) return;
    const primary = event.ctrlKey || event.metaKey;
    const shouldBlock = (primary && !event.altKey)
      ? (event.shiftKey ? ctrlShiftBlocked.has(event.code) : ctrlBlocked.has(event.code))
      : (event.altKey && !primary)
        ? altBlocked.has(event.code)
        : (!primary && !event.altKey && plainBlocked.has(event.key));
    if (shouldBlock) event.preventDefault();
  }
  addEventListener('keydown', blockBrowserShortcut, false);

  let focusActive = false;
  function notifyFocus(active) {
    if (active === focusActive) return;
    focusActive = active;
    parent.postMessage({ type: 'games-hub:focus', active }, location.origin);
  }
  addEventListener('focus', () => notifyFocus(true));
  addEventListener('pointerdown', () => notifyFocus(true), true);
  addEventListener('blur', () => notifyFocus(!!document.pointerLockElement));
  document.addEventListener('pointerlockchange', () => {
    notifyFocus(!!document.pointerLockElement || document.hasFocus());
  });
  addEventListener('pagehide', () => notifyFocus(false));

  function surface(width, height) {
    const scale = Math.min(1, 1600 / Math.max(width, height), Math.sqrt(1e6 / (width * height)));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.floor(width * scale));
    canvas.height = Math.max(1, Math.floor(height * scale));
    return canvas;
  }

  function png(canvas) {
    return new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
  }

  // Copy visible game pixels synchronously. WebGL can discard its back buffer
  // after compositing, so try again inside the next render callback if empty.
  function freeze(afterRender = false) {
    const layers = new Map();
    let largest, area = 0;
    for (const canvas of document.querySelectorAll('canvas')) {
      const rect = canvas.getBoundingClientRect();
      const visible = Math.max(0, Math.min(innerWidth, rect.right) - Math.max(0, rect.left))
        * Math.max(0, Math.min(innerHeight, rect.bottom) - Math.max(0, rect.top));
      const style = getComputedStyle(canvas);
      if (!visible || !canvas.width || !canvas.height || style.visibility !== 'visible' || style.opacity === '0') continue;
      if (layers.size >= 8) break;
      const copy = surface(canvas.width, canvas.height);
      const ctx = copy.getContext('2d');
      try {
        ctx.drawImage(canvas, 0, 0, copy.width, copy.height);
        const pixels = ctx.getImageData(0, 0, copy.width, copy.height).data;
        if (!afterRender && !pixels.some((v, i) => i % 4 !== 3 && v)) continue;
        if (afterRender && !pixels.some(v => v)) continue;
        layers.set(canvas, copy);
        if (visible > area) { largest = copy; area = visible; }
      } catch { /* Cross-origin textures can make a layer unreadable. */ }
    }
    return { layers, largest };
  }

  // Render HTML games and HUDs locally. Snapshot computed styles and replace
  // canvas elements with frozen pixels. Never send markup to the play page.
  async function composite(layers) {
    const width = innerWidth, height = innerHeight;
    const output = surface(width, height);
    const body = document.body;
    if (!body || body.getElementsByTagName('*').length > 1500) return null;
    const copy = body.cloneNode(true);
    const originals = [body, ...body.querySelectorAll('*')];
    const clones = [copy, ...copy.querySelectorAll('*')];
    const properties = ('display position inset width height min-width min-height max-width max-height ' +
      'box-sizing padding margin border border-radius background color opacity visibility overflow z-index ' +
      'font line-height white-space text-align text-shadow letter-spacing box-shadow transform transform-origin ' +
      'flex flex-direction flex-wrap justify-content align-items align-self gap grid-template-columns grid-template-rows ' +
      'grid-column grid-row place-items object-fit vertical-align').split(' ');
    for (let i = 0; i < originals.length; i++) {
      const node = originals[i];
      let clone = clones[i];
      if (node.matches('script,style,link,iframe,object,embed,textarea,input,video,audio,template')) {
        clone.remove();
        continue;
      }
      if (node.matches('canvas,img')) {
        const replacement = document.createElement('img');
        const layer = layers.get(node);
        if (layer) replacement.src = layer.toDataURL();
        else if (node.currentSrc && node.naturalWidth && node.naturalHeight) {
          try {
            const image = surface(node.naturalWidth, node.naturalHeight);
            image.getContext('2d').drawImage(node, 0, 0, image.width, image.height);
            replacement.src = image.toDataURL();
          } catch { /* Omit unreadable images. */ }
        }
        clone.replaceWith(replacement);
        clone = replacement;
      }
      if (!clone.style) continue;
      const style = getComputedStyle(node);
      clone.removeAttribute('style');
      for (const key of properties) clone.style.setProperty(key, style.getPropertyValue(key));
    }
    if (!layers.size && !copy.textContent.trim() && !copy.querySelector('img[src],svg')) return null;
    const html = new XMLSerializer().serializeToString(copy);
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">` +
      `<foreignObject x="${-scrollX}" y="${-scrollY}" width="${width}" height="${height + scrollY}">${html}</foreignObject></svg>`;
    const img = new Image();
    img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
    await img.decode();
    const ctx = output.getContext('2d');
    ctx.drawImage(img, 0, 0, output.width, output.height);
    if (!ctx.getImageData(0, 0, output.width, output.height).data.some(v => v)) return null;
    return png(output);
  }

  async function snapshot() {
    try {
      let frame = freeze();
      if (!frame.largest && document.querySelector('canvas')) {
        await new Promise(resolve => requestAnimationFrame(resolve));
        frame = freeze(true);
      }
      const { layers, largest } = frame;
      const result = await composite(layers).catch(() => null);
      return result || (largest ? await png(largest) : null);
    } catch {
      return null;
    }
  }

  addEventListener('message', async event => {
    if (event.source !== parent || event.origin !== location.origin ||
        event.data?.type !== 'games-hub:capture' || event.ports.length !== 1) return;
    const [port] = event.ports;
    const shot = pending ?? snapshot();
    if (document.pointerLockElement) document.exitPointerLock();
    port.postMessage(await shot);
    if (pending === shot) pending = null;
    port.close();
  });
})();
