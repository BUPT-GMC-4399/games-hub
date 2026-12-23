// An opaque frame can get a fresh HTTP cache partition on every visit.
// Only bridge plain, explicitly cacheable binary reads. Keep all other fetches native.
(() => {
  if (parent === window || !window.MessageChannel || !window.TransformStream || !window.fetch) return;
  const nativeFetch = window.fetch.bind(window);
  const root = location.pathname.match(/^\/play-files\/r5-[\da-f-]+\//)?.[0];
  if (!root) return;

  window.fetch = function (input, init) {
    const direct = () => nativeFetch(input, init);
    if (typeof input !== 'string' || !init ||
        (init.cache !== 'force-cache' && init.cache !== 'reload') ||
        Object.getPrototypeOf(init) !== Object.prototype ||
        Reflect.ownKeys(init).some(key => key !== 'cache' && key !== 'signal')) return direct();
    let url;
    try { url = new URL(input, document.baseURI); } catch { return direct(); }
    if (url.origin !== location.origin || url.username || url.password || url.search || url.hash ||
        !url.pathname.startsWith(root) || !/\.(bin|wasm|pck|data)$/i.test(url.pathname)) return direct();

    const { signal, cache } = init;
    if (signal && (!(signal instanceof AbortSignal) || signal.aborted)) return direct();
    return new Promise((resolve, reject) => {
      const { port1: port, port2 } = new MessageChannel();
      let timer = setTimeout(fallback, 1500);
      function finish() {
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
        port.close();
      }
      function abort() {
        port.postMessage('cancel');
        finish();
        reject(signal.reason);
      }
      function fallback() {
        port.postMessage('cancel');
        finish();
        resolve(direct());
      }
      signal?.addEventListener('abort', abort, { once: true });
      port.onmessageerror = fallback;
      port.onmessage = ({ data }) => {
        if (data === 'accepted') {
          clearTimeout(timer);
          timer = setTimeout(fallback, 120000);
          return;
        }
        if (!data?.body) return fallback();
        finish();
        // Propagate aborts even after fetch has resolved, during body reads.
        const body = signal ? data.body.pipeThrough(new TransformStream(), { signal }) : data.body;
        resolve(new Response(body, { headers: data.headers }));
      };
      parent.postMessage({ type: 'games-hub:asset', path: url.pathname, cache }, location.origin, [port2]);
    });
  };
})();
