import { api, type RuntimeEvent } from './api';

const kinds = new Set([
  'started', 'locked', 'unlocked', 'movement_spike', 'lock_failed',
  'console_warn', 'console_error', 'script_error', 'resource_error', 'rejection',
]);

function position(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 && value <= 0xffffffff
    ? value : undefined;
}

export function listenForRuntimeEvents(
  frame: HTMLIFrameElement,
  getTicket: () => Promise<string | null | undefined>,
) {
  let pending: RuntimeEvent[] = [];
  let budget = 20;
  let timeout: number | undefined;

  function flush() {
    window.clearTimeout(timeout);
    timeout = undefined;
    if (!pending.length) return;
    const batch = pending;
    pending = [];
    getTicket().then(ticket => {
      if (ticket) return api.reportRuntime(ticket, batch);
    }).catch(() => {}); // Reporting must never interrupt a game.
  }

  function receive(event: MessageEvent) {
    if (!budget || event.origin !== 'null' || !frame.contentWindow || event.source !== frame.contentWindow ||
        event.data?.type !== 'games-hub:runtime') return;
    const { kind, exception, file, line, column } = event.data;
    if (!kinds.has(kind)) return;
    budget--;
    pending.push({
      kind,
      exception: typeof exception === 'string' && exception.length <= 16 &&
        /^(?:Type|Range|Reference|Syntax|URI|Eval|Aggregate)?Error$/.test(exception) ? exception : undefined,
      file: typeof file === 'string' && file.length <= 86 &&
        /^[\w.-]{1,80}\.(?:m?js|html?|wasm)$/i.test(file) ? file : undefined,
      line: position(line),
      column: position(column),
    });
    timeout ??= window.setTimeout(flush, 500);
  }

  window.addEventListener('message', receive);
  window.addEventListener('pagehide', flush);
  return () => {
    window.removeEventListener('message', receive);
    window.removeEventListener('pagehide', flush);
    flush();
  };
}
