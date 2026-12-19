import { api, type GameDetail } from './api';

const MiB = 1024 * 1024;
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const reserved = new Set(['__proto__', 'constructor', 'prototype', 'userId', 'playerId', 'user_id', 'player_id']);

export type SharePrompt = {
  game: string;
  category: 'deck' | 'replay';
  publish: boolean;
  title: string;
  answer: (accepted: boolean) => void;
};

function check(value: unknown, message = '玩家数据请求格式错误'): asserts value {
  if (!value) throw new Error(message);
}

function size(text: string) {
  return new Blob([text]).size;
}

function localData(game: string, player: string | null, input: Record<string, unknown>, signal: AbortSignal) {
  const { action, slot, value, previous } = input;
  check(slot === 'draft' || slot === 'history');
  check(action === 'load' || action === 'save');
  const key = `games-hub.local.v1:${game}:${player ?? 'guest'}:${slot}`;
  const run = () => {
    signal.throwIfAborted();
    const before = localStorage.getItem(key);
    if (action === 'load') return { value: before };
    check(previous === undefined || previous === before, '另一页面已修改草稿，请导出后刷新');
    check(value === null || typeof value === 'string');
    if (value === null) localStorage.removeItem(key);
    else {
      check(size(value) <= MiB, '本地草稿超过 1 MiB，请精简后重试');
      localStorage.setItem(key, value);
    }
    return { saved: true };
  };
  // Compare and replace in a single critical section across tabs when available.
  return navigator.locks ? navigator.locks.request(key, { signal }, run) : run();
}

function canPrompt(frame: HTMLIFrameElement) {
  return window.top === window && document.activeElement === frame && !document.hidden &&
    !document.fullscreenElement && !document.pointerLockElement &&
    !document.querySelector('dialog[open], [data-recorder=stop]') &&
    typeof HTMLDialogElement !== 'undefined' && typeof HTMLDialogElement.prototype.showModal === 'function';
}

function checkPublicData(value: unknown, depth = 0) {
  if (!value || typeof value !== 'object') return;
  check(depth < 16, '公开内容层级过多');
  for (const [key, child] of Object.entries(value)) {
    check(!reserved.has(key), '公开内容包含保留字段');
    checkPublicData(child, depth + 1);
  }
}

// Only the play page chooses the account and game. The sandbox has no API
// credentials and receives results on its own one-shot reply port.
export function listenForPlayerData(
  frame: HTMLIFrameElement,
  url: string,
  getDetail: () => Promise<GameDetail> | null,
  getPlayer: (isLocal: boolean, signal: AbortSignal) => Promise<string | null | undefined>,
  prompt: (request: SharePrompt | null) => void,
) {
  const jobs = new Set<AbortController>();
  let mutation: AbortController | null = null;
  let lastPrompt = -Infinity;

  async function serve(payload: unknown, job: AbortController) {
    // A local compare-and-replace contains both the new and previous strings,
    // with JSON escaping. These never leave this page.
    check(typeof payload === 'string' && payload.length <= 4 * MiB + 4096, '请求过大');
    const input: Record<string, unknown> = JSON.parse(payload);
    check(input && typeof input === 'object' && !Array.isArray(input));
    const { kind, action, category, id, offset, playerId, data } = input;
    const { signal } = job;
    const [game, player] = await Promise.all([getDetail(), getPlayer(kind === 'local', signal)]);
    signal.throwIfAborted();
    check(game && game.play_url === url, '请刷新游戏');
    const publicRead = kind === 'shared' && (action === 'list' || action === 'load');
    if (!publicRead) {
      check(player !== undefined, '无法确认登录状态，暂时只能浏览公开内容。请先导出未保存的草稿，再刷新页面。');
      if (kind === 'local') return localData(game.id, player, input, signal);
      check(player, kind === 'shared' ? '请先登录 Games Hub。登录会切换草稿，请先导出访客草稿，登录后再导入。' : '请先登录 Games Hub');
    }
    // Forward exactly the parsed fields we reviewed, never a second interpretation
    // of an opaque JSON payload with duplicate keys.
    const send = () => api.playerData(game.id, player ?? null, JSON.stringify(input), signal);
    if (kind === 'save' || kind === 'custom') {
      check(size(payload) <= 258 * 1024, '每条数据最多 256 KiB');
      check(action === 'list' || action === 'load' || action === 'save' || action === 'delete');
      return send();
    }

    check(kind === 'shared' && (category === 'deck' || category === 'replay'));
    check(size(payload) <= MiB + 4096, '共享请求过大');
    const fields = (...names: string[]) => check(Object.keys(input).every(
      k => k === 'action' || k === 'kind' || k === 'category' || names.includes(k),
    ));
    if (action === 'list') {
      fields('offset');
      check(offset === undefined || (typeof offset === 'number' && Number.isInteger(offset) && offset >= 0 && offset <= 0xffffffff));
      return send();
    }
    if (action === 'remember') {
      // A private participation receipt cannot carry a recording, story or title.
      fields('playerId');
      check(category === 'replay' && typeof playerId === 'string' && uuid.test(playerId), '缺少有效的参局凭据');
      return send();
    }
    if (action === 'load' || action === 'delete') {
      fields('id');
      check(typeof id === 'string' && uuid.test(id));
      if (action === 'load') return send();
    } else {
      check(action === 'publish');
      fields('title', 'data', 'playerId');
      check(category === 'deck' ? playerId === undefined : typeof playerId === 'string' && uuid.test(playerId),
        '缺少有效的参局凭据');
      check(data && typeof data === 'object' && !Array.isArray(data));
      checkPublicData(data);
      check(size(JSON.stringify(data)) <= (category === 'deck' ? 128 * 1024 : MiB), '公开内容过大');
    }
    check(!mutation && performance.now() - lastPrompt >= 1000, '已有操作正在处理或请求过于频繁');
    check(canPrompt(frame), '请回到游戏，结束录音、退出原生全屏或鼠标锁定后重试');
    mutation = job;
    lastPrompt = performance.now();
    let title = input.title;
    if (action === 'delete') {
      // A sandbox cannot choose the title of an entry it wants to remove.
      const result = await api.playerData<{ item: { id: string; mine: boolean; title: string } }>(
        game.id, player ?? null, JSON.stringify({ kind, category, action: 'load', id }), signal,
      );
      check(result.item.id === id && result.item.mine, '只能删除自己发布的内容');
      title = result.item.title;
    }
    check(typeof title === 'string' && title.length <= 120 && title.trim() && [...title.trim()].length <= 60 &&
      !/[\p{Cc}\p{Bidi_Control}\p{Zl}\p{Zp}]/u.test(title), '请使用 1～60 字的标题');
    signal.throwIfAborted();
    check(canPrompt(frame), '请回到游戏后重试');
    const accepted = await new Promise<boolean>(answer => {
      signal.addEventListener('abort', () => answer(false), { once: true });
      prompt({ game: game.title, title, category, publish: action === 'publish', answer });
    });
    prompt(null);
    signal.throwIfAborted();
    check(accepted, '已取消操作');
    return api.playerData(game.id, player ?? null, JSON.stringify(input), signal, 'confirmed');
  }

  async function receive(event: MessageEvent) {
    if (!event.isTrusted || event.origin !== 'null' || event.source !== frame.contentWindow ||
        event.data?.type !== 'games-hub:player-data' || event.ports.length !== 1) return;
    const [port] = event.ports;
    const job = new AbortController();
    const timeout = window.setTimeout(() => job.abort(), 60_000);
    port.onmessage = ({ data }) => { if (data?.type === 'cancel') job.abort(); };
    try {
      check(jobs.size < 8, '请求过多，请稍后再试');
      jobs.add(job);
      const result = await serve(event.data.payload, job);
      if (!job.signal.aborted) port.postMessage({ ok: true, result });
    } catch (err) {
      port.postMessage({ ok: false, error: job.signal.aborted ? '页面已切换、取消或请求超时，请刷新核对' :
        err instanceof DOMException ? '浏览器未能保存本地数据，请检查存储空间和权限' :
        err instanceof Error ? err.message : '无法访问玩家数据' });
    } finally {
      clearTimeout(timeout);
      jobs.delete(job);
      if (mutation === job) mutation = null;
      port.close();
    }
  }

  const cancelWrite = () => mutation?.abort();
  const changed = () => {
    if (document.hidden || document.fullscreenElement || document.pointerLockElement) cancelWrite();
  };
  const abortAll = () => jobs.forEach(job => job.abort());
  window.addEventListener('message', receive);
  window.addEventListener('pagehide', abortAll);
  document.addEventListener('visibilitychange', changed);
  document.addEventListener('fullscreenchange', changed);
  document.addEventListener('pointerlockchange', changed);
  frame.addEventListener('load', cancelWrite);
  return () => {
    window.removeEventListener('message', receive);
    window.removeEventListener('pagehide', abortAll);
    document.removeEventListener('visibilitychange', changed);
    document.removeEventListener('fullscreenchange', changed);
    document.removeEventListener('pointerlockchange', changed);
    frame.removeEventListener('load', cancelWrite);
    abortAll();
  };
}
