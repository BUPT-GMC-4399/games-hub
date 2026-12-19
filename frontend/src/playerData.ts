import { api, type GameDetail } from './api';

// Only the play page chooses the account and game. The sandbox has no API
// credentials and receives results on its own one-shot reply port.
export function listenForPlayerData(
  frame: HTMLIFrameElement,
  url: string,
  getDetail: () => Promise<GameDetail> | null,
  getPlayer: () => Promise<string | undefined>,
) {
  const controller = new AbortController();
  const { signal } = controller;
  let pending = 0;

  async function receive(event: MessageEvent) {
    if (event.origin !== 'null' || event.source !== frame.contentWindow ||
        event.data?.type !== 'games-hub:player-data' || event.ports.length !== 1) return;
    const [port] = event.ports;
    pending++;
    try {
      const payload = event.data.payload;
      if (pending > 8) throw new Error('请求过多，请稍后再试');
      if (typeof payload !== 'string' || new Blob([payload]).size > 258 * 1024) {
        throw new Error('每条数据最多 256 KiB');
      }
      const [detail, player] = await Promise.all([getDetail(), getPlayer()]);
      if (signal.aborted || !detail || detail.play_url !== url) throw new Error('请刷新游戏');
      if (!player) throw new Error('请先登录 Games Hub');
      const result = await api.playerData(detail.id, player, payload, signal);
      if (!signal.aborted) port.postMessage({ ok: true, result });
    } catch (err) {
      port.postMessage({ ok: false, error: err instanceof Error ? err.message : '无法访问玩家数据' });
    } finally {
      pending--;
      port.close();
    }
  }

  window.addEventListener('message', receive);
  return () => {
    window.removeEventListener('message', receive);
    controller.abort();
  };
}
