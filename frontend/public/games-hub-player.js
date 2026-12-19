// Classic script for HTML games running in a Games Hub sandbox.
(() => {
  function request(operation) {
    return new Promise((resolve, reject) => {
      if (parent === window) throw new Error('请在 Games Hub 试玩页打开游戏');
      const payload = JSON.stringify(operation);
      const { port1, port2 } = new MessageChannel();
      const confirm = operation.kind === 'shared' && ['publish', 'delete'].includes(operation.action);
      const timer = setTimeout(() => {
        port1.postMessage({ type: 'cancel' });
        port1.close();
        reject(new Error('请求超时，请重新读取后再试'));
      }, confirm ? 90000 : 15000);
      port1.onmessage = ({ data }) => {
        clearTimeout(timer);
        port1.close();
        if (data.ok) resolve(data.result);
        else reject(new Error(data.error));
      };
      parent.postMessage({ type: 'games-hub:player-data', payload }, new URL(location.href).origin, [port2]);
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

  window.GamesHubPlayer = {
    saves: store('save'),
    custom: store('custom'),
    local: {
      load: slot => request({ kind: 'local', action: 'load', slot }),
      save: (slot, value, previous) => request({ kind: 'local', action: 'save', slot, value, previous }),
    },
    shared: {
      list: (category, offset = 0) => request({ kind: 'shared', action: 'list', category, offset }),
      load: (category, id) => request({ kind: 'shared', action: 'load', category, id }),
      publish: (category, title, data, playerId) =>
        request({ kind: 'shared', action: 'publish', category, title, data, playerId }),
      remove: (category, id) => request({ kind: 'shared', action: 'delete', category, id }),
      remember: playerId => request({ kind: 'shared', action: 'remember', category: 'replay', playerId }),
    },
  };
})();
