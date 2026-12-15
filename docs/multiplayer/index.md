# 游戏房间联机协议

Games Hub 内置了轻量级 WebSocket 房间联机中继服务。创作者无需自行搭建后端服务器，只需在沙盒游戏内接入本协议，即可为已发布作品提供 2–4 人的实时房间联机能力。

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
        resolve({ url: data.url, ticket: data.ticket, voice: data.voice === true });
      } else {
        reject(new Error(data?.error || '获取联机票据失败'));
      }
    };

    window.parent.postMessage(
      { type: 'games-hub:multiplayer-ticket' },
      '*',
      [channel.port2],
    );
  });
}
```

成功时试玩页返回 `{ ok: true, url, ticket, voice }`，其中：

- `url`：WebSocket 连接地址（如 `wss://games.luty.tech/multiplayer/ws`）。
- `ticket`：一次性 UUID 票据，绑定当前作品、**30 秒内有效**、仅可使用一次。
- `voice` 表示试玩页支持房间语音。玩家是否已开麦由下方的 `games-hub:voice-state` 通知。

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
| `{"type":"create","max_players":2,"public":false,"metadata":{...}}` | 创建新房间，`max_players` 范围为 `2` 至 `4`；`public`（可选，默认 `false`）决定是否在大厅公开展示；`metadata`（可选，默认 `null`）为房间自定义 JSON 元数据（序列化后不超过 `1 KiB`） |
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
| `invalid_capacity` | `create` 的 `max_players` 不在 `2..=4` 范围内 |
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
| 房间人数 | `2` – `4` 人 |
| 房间码格式 | 8 位字符，字符集 `ABCDEFGHJKLMNPQRSTUVWXYZ23456789`（剔除易混淆字符 `0/O/1/I`） |
| 房间元数据体积 | `metadata` 序列化后最大 `1 KiB`（1024 字节） |
| 单条消息体积 | 最大 `8 KiB`（8192 字节） |
| 消息发送频率 | 每条连接每秒最多 `60` 条消息 |
| 心跳保活 | 服务端每 `15` 秒发送一次 Ping，连续 `45` 秒无活动自动断开 |
| 并发与房间总量 | 全站最多 `256` 条同时在线联机连接、`128` 个活跃房间；每用户同时最多 `4` 张待消费票据 |
| 房间持久化 | 房间状态仅保存在当前服务进程内存中；玩家断线即自动离房，最后一人离开后房间关闭，服务重启时对局结束 |

## 房间语音

接入平台房间的游戏自动获得语音栏。玩家建房或加入房间后，点击试玩画面下方的「加入语音」即可收听，点击「开麦」才会申请麦克风权限。拒绝授权仍可收听。「关麦」释放麦克风，「退出语音」同时停止收听。退出游戏房间、断开游戏连接或重开游戏后，玩家需要重新加入语音。

使用 HTTPS 或本机 localhost 打开试玩页。平台只把音频转发给同房间已加入语音的其他玩家，房间中途加入的玩家也可以收听。声音经过服务器实时中继，服务端不录音。自建后端的房间需要额外接入平台房间才能使用这项能力。

### 按键说话和距离衰减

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
- `volumes` 按其他玩家的 `player_id` 设置本地音量，每次传入完整映射，取值为 0 到 1。省略的玩家按原音量播放，传 `{}` 恢复全部音量。距离衰减在收听端生效，不提供私密频道隔离。

### 部署与流量

反向代理需向同一后端进程转发 `/multiplayer/ws` 和 `/multiplayer/voice`，保留外部 Host、Origin 和 WebSocket 升级头。试玩页保管独立的一次性 `voice_ticket`。服务端根据配对游戏连接的实际房间分配语音会话，每次入房都会更新会话。每个试玩页跟随最近一次成功签发的联机票据，建议同一连接完成查房、进房和退房。

语音采用独立的 WebSocket，不占用游戏消息额度。音频为 16 kHz 单声道 16 位 PCM，每 20 ms 发送 640 字节。开麦时每人上行约 32 KB/s，四人同时开麦时每人下行约 96 KB/s，均未计协议开销。网络拥塞时语音可能延迟或断续。

## 最小客户端封装示例

```js
async function connectAndEnter(command, { onRoom, onRooms, onMessage, onError, onClose }) {
  const { url, ticket } = await requestMultiplayerTicket();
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
