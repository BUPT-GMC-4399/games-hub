// Classic script for HTML games running in a Games Hub sandbox.
(() => {
  function request(operation) {
    return new Promise((resolve, reject) => {
      if (parent === window) throw new Error('请在 Games Hub 试玩页打开游戏');
      const payload = JSON.stringify(operation);
      const { port1, port2 } = new MessageChannel();
      const timer = setTimeout(() => {
        port1.close();
        reject(new Error('请求超时，请重新读取后再试'));
      }, 15000);
      port1.onmessage = ({ data }) => {
        clearTimeout(timer);
        port1.close();
        if (data.ok) resolve(data.result);
        else reject(new Error(data.error));
      };
      parent.postMessage({ type: 'games-hub:player-data', payload }, location.origin, [port2]);
    });
  }

  function store(kind) {
    return {
      list: () => request({ kind, action: 'list' }),
      load: slot => request({ kind, action: 'load', slot }),
      save: (slot, data, version = null) => request({ kind, action: 'save', slot, data, version }),
      remove: (slot, version) => request({ kind, action: 'delete', slot, version }),
    };
  }

  window.GamesHubPlayer = { saves: store('save'), custom: store('custom') };
})();
