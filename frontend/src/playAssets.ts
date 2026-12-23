import type { GameDetail } from './api';

function supportsStreamTransfer() {
  try {
    const probe = new ReadableStream({ start(controller) { controller.close(); } });
    structuredClone(probe, { transfer: [probe] });
    return typeof TransformStream !== 'undefined';
  } catch {
    return false;
  }
}

// The host has a stable HTTP cache partition across sandbox navigations. Only
// the server chooses the version, body and cache policy. Never accept bytes,
// arbitrary URLs, request headers or credentials from a game.
export function listenForAssets(
  frame: HTMLIFrameElement,
  playUrl: string,
  getDetail: () => Promise<GameDetail> | null,
) {
  const root = /^\/play-files\/r5-[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}\//.exec(playUrl)?.[0] ?? '';
  if (!root) return;
  const supported = supportsStreamTransfer();
  const jobs = new Set<AbortController>();

  function onMessage(event: MessageEvent) {
    if (!frame.contentWindow || event.source !== frame.contentWindow || event.origin !== 'null' ||
        event.data?.type !== 'games-hub:asset' || event.ports.length !== 1) return;
    const [port] = event.ports;
    const { path, cache } = event.data;
    // Restrict both the prefix and the raw suffix: no encoded separators,
    // traversal, query variants, redirects, legacy aliases or other bundles.
    if (!supported || typeof path !== 'string' || path.length > 1024 || !path.startsWith(root) ||
        !/^(?:[\w-][\w.-]*\/)*[\w-][\w.-]*\.(bin|wasm|pck|data)$/i.test(path.slice(root.length)) ||
        (cache !== 'force-cache' && cache !== 'reload') || jobs.size >= 8) {
      port.postMessage(null);
      port.close();
      return;
    }

    const job = new AbortController();
    jobs.add(job);
    const abort = () => job.abort();
    port.onmessage = abort;
    // Bound idle jobs without imposing an overall deadline on slow downloads.
    let timeout = setTimeout(abort, 120_000);
    let sent = false;
    // Acknowledge immediately so older hosts can be detected before a slow GET.
    port.postMessage('accepted');
    async function serve() {
      const detail = await getDetail();
      if (job.signal.aborted || detail?.play_url !== playUrl) return;
      const response = await fetch(path, {
        cache, credentials: 'omit', mode: 'same-origin', redirect: 'error',
        referrerPolicy: 'no-referrer', signal: job.signal,
      });
      if (response.status !== 200 || !response.body ||
          response.headers.get('Access-Control-Allow-Origin') !== '*' ||
          !response.headers.get('Cache-Control')?.includes('immutable')) return;

      // Transfer the stream with backpressure so the game sees byte progress
      // and cancellation. Keep the job alive until the consumer is done.
      const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) {
          clearTimeout(timeout);
          timeout = setTimeout(abort, 120_000);
          controller.enqueue(chunk);
        },
      });
      const headers = Object.fromEntries(['content-type', 'content-length', 'cache-control']
        .filter(key => response.headers.has(key)).map(key => [key, response.headers.get(key)!]));
      port.postMessage({ body: readable, headers }, [readable]);
      sent = true;
      await response.body.pipeTo(writable, { signal: job.signal });
    }
    void serve().catch(() => {
      // After transfer, pipeTo propagates network errors to the game's reader.
    }).finally(() => {
      if (!sent) {
        abort();
        port.postMessage(null);
      }
      clearTimeout(timeout);
      jobs.delete(job);
      port.close();
    });
  }
  window.addEventListener('message', onMessage);
  return () => {
    window.removeEventListener('message', onMessage);
    for (const job of jobs) job.abort();
  };
}
