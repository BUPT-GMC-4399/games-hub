// The outer document owns the native bridge. The sandbox can only report
// its own position; it cannot open a device, change channels or read credentials.
type DesktopEvent = { type: 'ready' | 'expand' } | {
  type: 'pose'; x: number; y: number; z: number; yaw: number;
};

export function sendDesktop(event: DesktopEvent) {
  const host = window as Window & { ipc?: { postMessage: (data: string) => void } };
  host.ipc?.postMessage(JSON.stringify(event));
}

export function bindDesktopPlayer(frame: HTMLIFrameElement, openConsole: () => void) {
  let last = -Infinity;
  function position(event: MessageEvent) {
    if (!event.isTrusted || event.origin !== 'null' || !frame.contentWindow ||
        event.source !== frame.contentWindow || performance.now() - last < 30) return;

    const data = event.data;
    let x: number, y: number, z: number, yaw: number;
    if (data?.type === 'games-hub:desktop-pose') {
      ({ x, y, z, yaw } = data);
    } else if (data?.type === 'games-hub:voice') {
      const listener = data.spatial?.listener;
      if (!Array.isArray(listener?.position) || !Array.isArray(listener.forward)) return;
      [x, y, z] = listener.position;
      const [dx, , dz] = listener.forward;
      if (!Number.isFinite(dx) || !Number.isFinite(dz) || Math.hypot(dx, dz) < 1e-6) return;
      yaw = Math.atan2(-dx, -dz) * 180 / Math.PI;
    } else return;

    if (![x, y, z, yaw].every(n => Number.isFinite(n) && Math.abs(n) < 1e6)) return;
    last = performance.now();
    sendDesktop({ type: 'pose', x, y, z, yaw });
  }
  window.addEventListener('message', position);
  window.addEventListener('games-hub:open-console', openConsole);
  return () => {
    window.removeEventListener('message', position);
    window.removeEventListener('games-hub:open-console', openConsole);
  };
}
