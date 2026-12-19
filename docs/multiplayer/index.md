# 游戏房间联机协议

Games Hub 内置 WebSocket 房间中继。沙盒游戏按需申请房间，默认支持 2–4 人，管理员可将上限调整到 8 人。已有游戏按原请求建房，例如双人游戏的房间仍只接纳两人。

游戏代码负责玩法逻辑、回合顺序、状态同步与胜负判定；Games Hub 负责鉴权、房间码管理、成员变动广播与消息转发。

::: tip 可运行的完整示例
仓库中的 [`examples/multiplayer-tic-tac-toe.html`](https://github.com/BUPT-GMC-4399/games-hub/blob/main/examples/multiplayer-tic-tac-toe.html) 是一款完整的双人联机井字棋单 HTML 游戏。你可以直接将其上传并发布，登录后打开试玩页体验建房与输码加入。
:::

## 接入前提

- 作品状态必须为 **已发布（`published`）**，且从 Games Hub 试玩页（`/play/<slug>`）的沙盒 iframe 中打开。
- 参与联机的玩家均需 **登录 Games Hub 账号**。
- 游戏连接 `/multiplayer/ws` 校验沙盒来源（`Origin: null`）与一次性票据。试玩页单独管理[房间语音](#房间语音)。

## 三步接入流程

### 第 1 步：向试玩页申请一次性联机票据

由于沙盒游戏无法读取主站登录态，游戏需创建一对 `MessageChannel`，先在 `channel.port1` 上监听回复，再把 `channel.port2` 通过 `postMessage` 发送给父窗口：

```js
function requestMultiplayerTicket(timeoutMs = 8000) {
  return new Promise((resolve, reject) => {
    if (window.parent === window) {
      reject(new Error('请上传到 Games Hub 后从试玩页打开'));
      return;
    }
    const channel = new MessageChannel();
    const timer = setTimeout(() => {
      channel.port1.close();
      reject(new Error('试玩页未响应，请刷新后重试'));
    }, timeoutMs);

    channel.port1.onmessage = ({ data }) => {
      clearTimeout(timer);
      channel.port1.close();
      if (data?.ok) {
        resolve({
          url: data.url, ticket: data.ticket,
          voice: data.voice === true, recording: data.recording === true,
        });
      } else {
        reject(new Error(data?.error || '获取联机票据失败'));
      }
    };

    channel.port1.onmessageerror = () => {
      clearTimeout(timer);
      channel.port1.close();
      reject(new Error('无法读取联机票据'));
    };
    try {
      window.parent.postMessage(
        { type: 'games-hub:multiplayer-ticket' },
        '*',
        [channel.port2],
      );
    } catch (error) {
      clearTimeout(timer);
      channel.port1.close();
      channel.port2.close();
      reject(error);
    }
  });
}
```

成功时试玩页返回 `{ ok: true, url, ticket, voice, recording }`。

- `url`：WebSocket 连接地址（如 `wss://games.luty.tech/multiplayer/ws`）。
- `ticket`：一次性 UUID 票据，绑定当前作品、**30 秒内有效**、仅可使用一次。
- `voice` 表示试玩页支持房间语音。玩家是否已开麦由下方的 `games-hub:voice-state` 通知。
- `recording` 表示试玩页支持[单次录音](#单次录音)。只有值为 `true` 时才显示录音入口。这个字段与 `voice` 相互独立，均不代表玩家已授权使用麦克风。

### 第 2 步：连接 WebSocket 并完成握手

打开返回的 `url` 后，**第一条消息** 必须发送 `connect` 指令携带 `ticket`（需在 5 秒内完成）：

```json
{ "type": "connect", "ticket": "<ticket>" }
```

验证通过后，服务端返回 `ready` 事件并分配本次连接的临时玩家 ID：

```json
{ "type": "ready", "player_id": "550e8400-e29b-41d4-a716-446655440000" }
```

### 第 3 步：创建 / 加入房间并广播消息

收到 `ready` 后，即可发送房间指令。

## 协议消息规范

### 客户端 → 服务端

| 消息格式 | 说明 |
| :--- | :--- |
| `{"type":"connect","ticket":"<uuid>"}` | 建连后的首条鉴权消息 |
| `{"type":"create","max_players":2,"public":false,"metadata":{...}}` | 创建房间。`max_players` 为 2 至站点上限（4 或 8）的整数。`public` 默认 `false`，决定大厅是否展示该房间。`metadata` 默认为 `null`，序列化后最多 1 KiB |
| `{"type":"list_rooms"}` | 查询当前作品下所有公开（`public: true`）且未满员的房间列表 |
| `{"type":"join","code":"ABCD2345"}` | 加入当前作品下的指定房间（8 位房间码，自动忽略首尾空格并转大写） |
| `{"type":"send","payload":{...}}` | 向房间内**所有成员（包含发送者自身）**广播任意 JSON `payload` |
| `{"type":"leave"}` | 主动离开当前房间 |

### 服务端 → 客户端

| 消息格式 | 触发时机与说明 |
| :--- | :--- |
| `{"type":"ready","player_id":"<uuid>"}` | `connect` 票据校验成功，分配本次连接的 `player_id` |
| `{"type":"room","code":"ABCD2345","host_id":"<uuid>","public":false,"members":["<uuid>",...],"max_players":2,"metadata":null}` | 创建、加入或有成员离开房间时推送给房内玩家；`host_id` 为当前房主（房主离开时自动顺延给房内下一位成员）；`members` 顺序即入房顺序，可直接用于决定先手/阵营 |
| `{"type":"rooms","rooms":[{"code":"ABCD2345","member_count":1,"max_players":2,"host_id":"<uuid>","metadata":null}]}` | 响应 `list_rooms` 指令，返回当前作品下所有公开且未满员的房间信息 |
| `{"type":"message","from":"<uuid>","payload":{...}}` | 房间内任意成员调用 `send` 后广播的业务消息 |
| `{"type":"left"}` | 响应主动 `leave` 指令 |
| `{"type":"error","code":"<error_code>"}` | 请求失败或触发限制时返回错误码 |

## 错误码一览

| 错误码 | 含义 |
| :--- | :--- |
| `invalid_ticket` | 首条消息非法、票据不存在、已过期（超过 30 秒）或已被使用 |
| `already_connected` | 已完成握手后重复发送 `connect` |
| `already_in_room` | 当前连接已在某个房间内，尝试重复 `create` 或 `join` |
| `invalid_capacity` | 建房人数小于 2 或大于站点上限，尚未进入房间，可使用原连接重试 |
| `metadata_too_large` | `create` 携带的 `metadata` 序列化后超过 `1 KiB`（1024 字节） |
| `rooms_full` | 服务端活跃房间数已达上限（128 个） |
| `room_not_found` | 房间码不存在，或该房间属于另一款作品 |
| `room_full` | 目标房间人数已满 |
| `not_in_room` | 未加入房间时发送了 `send` |
| `invalid_message` | JSON 格式无效、指令未知或发送了二进制帧 |
| `rate_limited` | 触发消息速率限制，服务端将随后断开连接 |

## 容量限制与生命周期

| 参数 | 上限 / 行为 |
| :--- | :--- |
| 房间人数 | 默认 2–4 人，管理员启用大房间后为 2–8 人 |
| 房间码格式 | 8 位字符，字符集 `ABCDEFGHJKLMNPQRSTUVWXYZ23456789`（剔除易混淆字符 `0/O/1/I`） |
| 房间元数据体积 | `metadata` 序列化后最大 `1 KiB`（1024 字节） |
| 单条消息体积 | 最大 `8 KiB`（8192 字节） |
| 消息发送频率 | 每条连接每秒最多 `60` 条消息 |
| 心跳保活 | 服务端每 `15` 秒发送一次 Ping，连续 `45` 秒无活动自动断开 |
| 并发与房间总量 | 全站最多 `256` 条同时在线联机连接、`128` 个活跃房间；每用户同时最多 `4` 张待消费票据 |
| 房间持久化 | 房间状态仅保存在当前服务进程内存中；玩家断线即自动离房，最后一人离开后房间关闭，服务重启时对局结束 |

如需在离房后分享回放，请保留成功建房或加入时的 `ready.player_id`，并在本局完成时调用 [GamesHubPlayer.shared.remember](/guide/player-data#参局凭据)。登记仅记录账号、游戏与连接编号的关联。平台不会自动保存房间消息或录制房间语音。

### 兼容不同容量的服务器

需要 8 人且支持小房间的游戏可以先请求 8 人，仅在建房收到 `invalid_capacity` 时回退一次。以下函数在收到 `ready` 后调用，复用当前连接和语音会话。只支持 8 人玩法的游戏应提示玩家当前站点不支持该人数。

```js
function createParty(ws, onCreated, onError) {
  let capacity = 8
  const create = () => ws.send(JSON.stringify({ type: 'create', max_players: capacity }))
  function handle({ data }) {
    const msg = JSON.parse(data)
    if (msg.type === 'error' && msg.code === 'invalid_capacity' && capacity === 8) {
      capacity = 4
      create()
      return
    }
    if (msg.type !== 'room' && msg.type !== 'error') return
    ws.removeEventListener('message', handle)
    if (msg.type === 'room') onCreated(msg.code, msg.max_players)
    else onError(msg.code)
  }
  ws.addEventListener('message', handle)
  create()
}
```

房间列表和入房通知中的 `max_players` 是该房间的固定容量。游戏自行管理的机器人或题库人数限制不会改变平台容量。大厅和开局检查应使用实际容量与游戏规则允许人数的较小值。

### 分片传输与回执

每条连接仍为每秒 60 条消息，单条 8 KiB 包括 JSON 外层和编码开销。中继会把每条消息广播给所有成员，发送者收到自己的回送只代表中继已经接收。发送录音等较大内容时，建议按实测编码长度分片，限制并发批次，给计时、投票和回执留出额度。分片带上轮次与序号，等待当前成员收齐后再开始播放。超时只补缺片，并为断线玩家提供重连或跳过机制。

游戏广播队列按房间共享，2–4 人房间保留 32 条，5–8 人房间保留 128 条。队列溢出时跟不上进度的游戏连接会断开。游戏应合并过时的状态更新，并在重连时同步完整状态。

## 房间语音

接入平台房间的游戏自动获得语音栏。玩家建房或加入房间后，点击试玩画面下方的「加入语音」即可收听，点击「开麦」才会申请麦克风权限。拒绝授权仍可收听。「关麦」释放麦克风，「退出语音」同时停止收听。退出游戏房间、断开游戏连接或重开游戏后，玩家需要重新加入语音。

使用 HTTPS 或本机 localhost 打开试玩页。平台只把音频转发给同房间已加入语音的其他玩家，房间中途加入的玩家也可以收听。声音经过服务器实时中继，服务端不录音。自建后端的房间需要额外接入平台房间才能使用这项能力。

### 按键说话和距离衰减

试玩页使用浏览器默认采样率连接麦克风和扬声器。音频线程在收发时转换采样率，网络仍传输 16 kHz 单声道音频。麦克风断开时会自动关麦，重新连接设备后可再次点击「开麦」。

普通房间语音无需改动游戏。游戏需要控制发言时机时，可以监听试玩页发送的 `games-hub:voice-state`。事件包含游戏连接的 `player_id`、房间码 `code`、是否加入语音 `joined`、玩家是否开麦 `mic` 和当前是否允许发送语音 `transmitting`。首次收到状态时同步游戏规则，此后按玩法变化更新。

```js
// 例：按住 V 对讲，松开按键、窗口失焦或角色死亡时停止发言。
let roomVoice;
let held = false;
let alive = true;
function updateTalk() {
  if (!roomVoice) return;
  const { player_id, code } = roomVoice;
  window.parent.postMessage({
    type: 'games-hub:voice', player_id, code, transmit: held && alive,
  }, '*');
}
window.addEventListener('message', ({ source, data }) => {
  if (source !== window.parent || data?.type !== 'games-hub:voice-state') return;
  roomVoice = data;
  updateTalk();
});
window.addEventListener('keydown', (e) => {
  if (e.code === 'KeyV' && !e.repeat) { held = true; updateTalk(); }
});
window.addEventListener('keyup', (e) => {
  if (e.code === 'KeyV') { held = false; updateTalk(); }
});
window.addEventListener('blur', () => { held = false; updateTalk(); });
// 在角色死亡和复活时更新 alive 并调用 updateTalk()。

// 按需传入其他成员的 player_id 和距离，20 个游戏单位之外静音。
function updateDistances(players) {
  if (!roomVoice) return;
  const { player_id, code } = roomVoice;
  const volumes = Object.fromEntries(players.map(({ id, distance }) =>
    [id, Math.max(0, 1 - distance / 20)]));
  window.parent.postMessage({ type: 'games-hub:voice', player_id, code, volumes }, '*');
}
```

试玩页只处理当前沙盒窗口发来的、与当前 `player_id` 和 `code` 匹配的控制消息。点击游戏画面后，游戏才能收到键盘事件。以下两个控制字段可按需提供。

- `transmit` 默认为 `true`。`false` 暂停发送，`true` 仅在玩家已主动开麦时恢复发送。游戏无法申请权限、代替玩家加入语音或读取音频流。
- `volumes` 按其他玩家的 `player_id` 设置本地音量，一次提交最多 7 位队友的完整映射，取值为 0 到 1。省略的玩家按原音量播放，传 `{}` 恢复全部音量。距离衰减在收听端生效，不提供私密频道隔离。

### 部署与流量

反向代理需向同一后端进程转发 `/multiplayer/ws` 和 `/multiplayer/voice`，保留外部 Host、Origin 和 WebSocket 升级头。试玩页保管独立的一次性 `voice_ticket`。服务端根据配对游戏连接的实际房间分配语音会话，每次入房都会更新会话。每个试玩页跟随最近一次成功签发的联机票据，建议同一连接完成查房、进房和退房。

服务器从环境变量 `MULTIPLAYER_MAX_PLAYERS` 读取单房上限，允许 `4`（默认）或 `8`，配置值非法时启动报错。使用仓库的 Compose 模板时，在服务器的 `.env` 设置 `MULTIPLAYER_MAX_PLAYERS=8` 并重建应用容器即可开放。恢复为 `4` 并重建即可关闭。请在无活跃房间时操作，重启会结束所有内存中的对局。

语音采用独立的 WebSocket，不占用游戏消息额度。音频为 16 kHz 单声道 16 位 PCM，每 20 ms 发送 640 字节。每份音频向其余听众各转发一次。下表按所有成员都加入并同时开麦估算，使用十进制 KB/s，仅计原始音频。

| 人数 | 每人上行 | 每人下行 | 服务器单房上行（发给玩家） | 每秒转发帧数 |
| --- | ---: | ---: | ---: | ---: |
| 4 | 32 KB/s | 96 KB/s | 384 KB/s | 600 |
| 8 | 32 KB/s | 224 KB/s | 1,792 KB/s | 2,800 |

每个下行帧还带有 36 字节的发送者编号。8 人同时开麦时，服务器单房发出约 15.14 Mbit/s，尚未计入 WebSocket、TLS、代理及游戏消息。仅一人发言时，原始音频下行合计约 224 KB/s。启用前请在目标硬件上同时测试多个房间，关注 CPU、内存、出口带宽、消息积压和断线率。全站连接和房间数上限不代表可同时承载的满麦房间数。

语音广播与游戏广播使用独立队列。5–8 人房的语音队列为 64 帧，2–4 人房为 32 帧。服务器跳过排队超过 160 ms 的语音，浏览器为每位发言者最多排队 6 帧，并在音频上下文挂起时清空缓存。网络拥塞时可能短暂断音。游戏可使用 `transmit` 在轮流发言时暂停其他人的发送。

## 最小客户端封装示例

```js
async function connectAndEnter(command, { onRoom, onRooms, onMessage, onError, onClose }) {
  const { url, ticket, recording } = await requestMultiplayerTicket();
  const ws = new WebSocket(url);
  let playerId = null;

  ws.addEventListener('open', () => {
    ws.send(JSON.stringify({ type: 'connect', ticket }));
  });

  ws.addEventListener('message', ({ data }) => {
    const msg = JSON.parse(data);
    if (msg.type === 'ready') {
      playerId = msg.player_id;
      if (command) {
        ws.send(JSON.stringify(command));
      }
    } else if (msg.type === 'room') {
      onRoom?.(msg, playerId);
    } else if (msg.type === 'rooms') {
      onRooms?.(msg.rooms, playerId);
    } else if (msg.type === 'message') {
      onMessage?.(msg, playerId);
    } else if (msg.type === 'error') {
      onError?.(msg.code);
    }
  });

  ws.addEventListener('close', () => onClose?.());

  return {
    recording,
    listRooms: () => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'list_rooms' }));
      }
    },
    sendPayload: (payload) => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'send', payload }));
      }
    },
    leave: () => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'leave' }));
      }
      ws.close();
    },
  };
}

// 创建 2 人私密房间（兼容旧写法）：
// const client = await connectAndEnter({ type: 'create', max_players: 2 }, handlers);
// 创建公开房间并附带自定义元数据：
// const client = await connectAndEnter({ type: 'create', max_players: 4, public: true, metadata: { title: '友谊赛' } }, handlers);
// 查询公开房间大厅：
// const client = await connectAndEnter({ type: 'list_rooms' }, handlers);
// 加入已有房间：
// const client = await connectAndEnter({ type: 'join', code: 'ABCD2345' }, handlers);
```

## 单次录音

作品需要一段可以回放的声音时，可请试玩页代为录制。玩家在试玩页点击「允许并开始录音」，停止后可试听、重录或取消。只有点击「交给作品」后，游戏才会收到一个 `Blob`。整个过程不会向游戏开放实时音轨。

### 发起条件

- 登录后用 HTTPS 或 localhost 直接打开试玩页，浏览器需支持麦克风和 `MediaRecorder`。复用本次联机票据返回的 `recording`，无需加入房间语音或为每次录音重新申请票据。旧版试玩页缺少该字段时按不支持处理。
- 在游戏内的点击事件中直接发请求。此时页面应可见、焦点在游戏内，试玩页没有打开的对话框。先退出浏览器原生全屏并解除指针锁定。一次只能处理一个请求，两次受理至少间隔 1 秒。
- 房间语音与录音共用麦克风。正在开麦时先点「关麦」，仅设置 `transmit: false` 仍会占用设备。玩家拒绝授权、设备不可用或请求超时，都应允许继续游戏，例如提供文字输入。

### 消息和时限

每次新建一个 `MessageChannel`。在 `port1` 注册监听器，向父窗口发送 `{ type: 'games-hub:record-audio', version: 1 }`，并且只转交 `port2`。试玩页只接受当前沙盒 iframe 发来的请求。后续消息都经该端口传递。

| 方向 | 消息 | 含义 |
| :--- | :--- | :--- |
| 试玩页 → 游戏 | `{ status: 'ready' }` | 已受理，等待玩家确认。此时尚未开始录音 |
| 试玩页 → 游戏 | `{ status: 'recording' }` | 已开始录音。重录时会再次收到 |
| 游戏 → 试玩页 | `{ type: 'cancel' }` | 取消本次请求并丢弃录音 |
| 试玩页 → 游戏 | `{ ok: true, blob }` | 玩家已确认交付，录音文件在 `blob` 中 |
| 试玩页 → 游戏 | `{ ok: false, error }` | 请求被拒、取消、超时或录音失败，`error` 是提示文本 |

单段最多录制 **89 秒**，文件上限 **4 MiB**。从受理到交付共 **145 秒**，包括授权、试听与重录。每次开录时会为试听与交付预留 10 秒，剩余时间较短时会提前停止。切换到后台、重新加载游戏、进入原生全屏或锁定指针都会丢弃未交付的录音。游戏离开录音环节时应先发 `cancel` 再关闭端口。旧版页面或错误的请求格式可能没有回复，请设置本地超时。

### 在游戏中试听

把下面的示例与上文的 `requestMultiplayerTicket` 和 `connectAndEnter` 放在同一脚本中，在页面加载后运行。已有联机连接的游戏应复用 `client`，只调用一次 `addRecordingControls(client)`。示例只在本地播放。

```js
function addRecordingControls(client) {
  if (client.recording !== true) return;
  const button = document.createElement('button');
  const info = document.createElement('span');
  const audio = document.createElement('audio');
  button.type = 'button';
  button.textContent = '录音';
  audio.controls = true;
  audio.hidden = true;
  document.body.append(button, info, audio);

  let preview, cancel;
  function clearPreview() {
    audio.pause();
    audio.removeAttribute('src');
    if (preview) URL.revokeObjectURL(preview);
    preview = undefined;
    audio.hidden = true;
  }
  window.addEventListener('pagehide', () => {
    cancel?.();
    clearPreview();
  });

  button.onclick = () => {
    if (cancel) return cancel();
    const { port1, port2 } = new MessageChannel();
    let timer = setTimeout(() => abort('试玩页未响应'), 5000);
    function finish(text) {
      clearTimeout(timer);
      port1.close();
      cancel = undefined;
      button.textContent = '录音';
      info.textContent = text;
    }
    function abort(text) {
      port1.postMessage({ type: 'cancel' });
      finish(text);
    }
    cancel = () => abort('已取消');
    button.textContent = '取消录音';
    info.textContent = '正在请求录音…';
    port1.onmessageerror = () => abort('无法读取录音');
    port1.onmessage = ({ data }) => {
      if (data?.status === 'ready') {
        clearTimeout(timer);
        timer = setTimeout(() => abort('录音超时'), 150000);
        info.textContent = '请在试玩页确认';
      } else if (data?.status === 'recording') {
        info.textContent = '请在试玩页停止录音并确认交付';
      } else if (data?.ok === true && data.blob instanceof Blob) {
        finish('已收到录音');
        clearPreview();
        audio.src = preview = URL.createObjectURL(data.blob);
        audio.hidden = false;
      } else {
        finish(data?.error || '未收到录音');
      }
    };
    try {
      window.parent.postMessage(
        { type: 'games-hub:record-audio', version: 1 }, '*', [port2],
      );
    } catch {
      port2.close();
      finish('无法请求录音');
    }
  };
}

// 单独试用时建立一次连接，已有 client 的游戏可省略这段。
connectAndEnter(null, {}).then(client => {
  addRecordingControls(client);
  window.addEventListener('pagehide', () => client.leave(), { once: true });
}).catch(error => console.error(error.message));
```

`blob.type` 由浏览器决定，可能是 WebM、MP4 或 Ogg，可能包含编码参数。播放器应处理格式不兼容的情况。试听结束后不再使用的对象 URL 应及时释放。

试玩页只把文件交给发起请求的游戏，不会上传、保存到平台或广播给房间。若作品另行上传或分享，请提前说明用途、接收者和保存期限。联机房间只转发 JSON，单条消息上限为 8 KiB，不能直接发送 `Blob`。
