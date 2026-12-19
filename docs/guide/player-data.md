# 云存档、草稿与公开分享

登录后打开任意已发布游戏，Games Hub 会在「我的看板 → 游玩历史」记录最近游玩时间和累计进入次数。每个游戏显示一行，按最近游玩时间排序。点击「继续游玩」可再次打开游戏。重开当前画面不会增加次数。游客可以试玩，平台只统计作品的总访问量。

点击「存档与自定义内容」可以查看、导出或删除数据。导入 JSON 时选择一个新名称，已存在的同名数据会受到保护。数据按账号和作品保存，作品更新后仍可读取。下架后暂时隐藏，永久删除作品会一并删除数据。

游玩历史记录打开过的游戏。若要让玩家回看具体对局，游戏需要自行生成回放，保存到本机，并在玩家决定公开时调用分享接口。

## 游戏接入

游戏决定要保存哪些进度、何时保存、如何恢复。上传仓库里的 `examples/player-data.html` 可验证关卡进度和配色的跨设备同步。已有游戏可在自己的入口 HTML 中加载以下脚本。

```html
<script src="/games-hub-player.js"></script>
```

| GamesHubPlayer 接口 | 可见范围 | 每个游戏的容量 |
| --- | --- | --- |
| `saves` 和 `custom` | 登录账号私有，可跨设备读取 | 每人每类 32 条，每条 256 KiB |
| `local` | 同一浏览器中的当前账号或访客 | `draft` 和 `history` 各 1 MiB |
| `shared` 的 `deck` | 所有人，包括访客 | 每人同时公开 20 本题库，每本 128 KiB |
| `shared` 的 `replay` | 所有人，包括访客 | 每人同时公开 5 份回放，每份 1 MiB |

所有方法返回 Promise。脚本通过 `games-hub:player-data` 和一次性消息端口与试玩页通信。游戏更新版本后仍可读取同一游戏此前保存的数据。旧版 SDK 可能只有 `saves` 和 `custom`，接入新功能前可检查 `GamesHubPlayer.local` 和 `GamesHubPlayer.shared`。

## 个人云存档和自定义内容

`GamesHubPlayer.saves` 用于关卡、背包等进度，`GamesHubPlayer.custom` 用于玩家创建的地图、配色或配置。两类数据可以使用相同名称。名称长度为 1 到 64 个字符，不能包含控制字符或首尾空白。保存或修改私有条目不会向其他玩家公开内容。

```js
const { saves, custom } = GamesHubPlayer
let progress = await saves.load('主存档')
const level = progress?.data?.level ?? 1

async function completeLevel(next) {
  progress = await saves.save('主存档', { level: next }, progress?.version)
}

const map = await custom.load('我的地图')
await custom.save('我的地图', { tiles: [1, 0, 2] }, map?.version)
```

| 方法 | 返回结果 |
| --- | --- |
| `list()` | 按更新时间倒序返回包含 `slot`、`version`、`bytes`、`updated_at` 的数组 |
| `load(slot)` | 存在时返回 `{ data, version }`，未创建时返回 `null` |
| `save(slot, data, version?)` | 首次创建省略版本，更新时传入上次读取或写入的版本，成功后返回新的 `{ version }` |
| `remove(slot, version)` | 传入当前版本删除，成功后返回 `null` |

只传入可用 JSON 表示的数据。读取时校验类型和范围，并为旧版数据保留迁移逻辑。保存时等待上次写入完成。游客、网络故障、超出配额和版本冲突都会使 Promise 失败。请捕获错误并保留当前进度，出现冲突或超时后重新读取，由玩家决定如何处理差异。

主页面绑定当前作品和登录账号，沙盒无法通过该接口指定其他作品、读取游玩历史或取得会话凭证。当前游戏的脚本可以读取其名下的数据，请勿导入密码、令牌或个人隐私信息。

## 本机草稿与最近对局

使用 `local.load(slot)` 和 `local.save(slot, value, previous?)` 在试玩页所在浏览器读写文本。可用的 `slot` 为 `draft` 和 `history`。没有记录时返回 `{ value: null }`，写入成功返回 `{ saved: true }`。传入 `value: null` 清空当前槽。传入 `previous` 时，只有旧值完全一致才写入，包括首次写入时的 `null`。

```js
const { local } = GamesHubPlayer
let { value: previous } = await local.load('draft')
const draft = previous === null ? { title: '', lines: [] } : JSON.parse(previous)

// 合并连续输入，等上次写入结束后再保存下一份草稿。
async function saveDraft(current) {
  const next = JSON.stringify(current)
  await local.save('draft', next, previous)
  previous = next
}
```

游戏应在输入变化时保存原始编辑状态，允许暂时不完整的内容。等写入成功再显示已保存。浏览器支持 Web Locks 时，试玩页会串行处理多个标签页对同一槽的读写。若出现冲突、存储空间不足或登录身份无法确认，请保留编辑内容并提供导出。清除站点数据会丢失草稿。访客在同一浏览器共享访客槽，登录后会切换到账号自己的槽。切换前请先导出需要保留的内容。

本地存储按当前试玩页识别的账号选择。在其他标签页切换账号或退出后，请先刷新原试玩页再继续编辑，避免写入原账号的本地槽。

## 公开题库与回放

玩家主动发布后，其他人下次请求列表即可看到新内容。建议游戏启动和玩家手动刷新时拉取目录，选中项目时获取并验证内容。开局菜单只列出内置和已发布题库。编辑已发布的题库时，把修改保留为本地草稿，重新发布会生成独立副本。

| `GamesHubPlayer.shared` 方法 | 返回值 |
| --- | --- |
| `list(category, offset = 0)` | `{ items, more, used, limit }`，按发布时间倒序每页 50 项，`used` 是当前账号已用名额 |
| `load(category, id)` | `{ item, data }`，下架后读取会失败 |
| `publish(category, title, data, playerId?)` | `{ item }`，题库省略最后一个参数，回放必须传入 |
| `remove(category, id)` | `{ removed: true }`，仅发布者可下架，成功后释放名额 |
| `remember(playerId)` | `{ remembered: true }`，登记私人参局凭据，便于以后公开回放 |

`category` 取 `deck` 或 `replay`。`item` 含 `id`、`title`、`createdAt` 和本人发布标记 `mine`。游客只能浏览，`mine` 为假且 `used` 为 0。

```js
const { shared } = GamesHubPlayer
async function listDecks() {
  const decks = []
  for (;;) {
    const { items, more } = await shared.list('deck', decks.length)
    decks.push(...items)
    if (!more) return decks
  }
}

// 在玩家点击公开并完成游戏自己的格式检查后调用。
async function publishDeck(validatedDeck) {
  const { item } = await shared.publish('deck', validatedDeck.name, validatedDeck)
  return item.id
}
```

发布和下架需要登录，并在试玩页显示确认框。请从可见且获得焦点的游戏页面发起，先结束录音、退出原生全屏和鼠标锁定。玩家取消、切走页面或请求超时会导致操作失败。若确认后断网，请先刷新列表核对结果，再决定是否重试。

### 参局凭据

游戏从[联机连接](/multiplayer/)保存本次 `ready.player_id`。只有成功建房或入房后才能登记。服务进程保留最近 6 小时的参局记录，最多 4096 条，重启或容量淘汰可能提前失效。若玩家需要日后分享，在对局结束时调用 `remember`。每账号每游戏保留最近登记的 20 个不同连接编号，重启后仍可使用。登记不会发送故事或录音，也不会占用公开名额。发布时有短期记录或持久凭据即可。

```js
// 将编号与已结算的本机回放关联。登记失败时也应保留本机内容。
async function recordParticipation(playerId) {
  await GamesHubPlayer.shared.remember(playerId)
}

// 只发送允许公开的字段。连接编号单独传递，不写入公开内容。
async function publishReplay(playerId, title, anonymousLines) {
  const data = { version: 1, lines: anonymousLines }
  return GamesHubPlayer.shared.publish('replay', title, data, playerId)
}
```

平台只核验该账号曾加入本游戏的房间，无法证明具体成绩、故事和录音的真实性或归属。游戏应仅允许选择本人参与且已经结算的对局。读取他人作品时按游戏规则校验版本、结构和长度，使用 `textContent` 显示外部文字。字段限制与请求格式见[玩家数据 API](/reference/api#玩家数据)。

公开前应说明所有人都能读取和复制内容，下架无法收回别人已保存的副本。建议使用匿名署名，移除房间码、账号标识、票据和未揭晓的内容。[单次录音](/multiplayer/#单次录音)授权和房间内播放均不包含公开授权。分享原声前请另行取得相关人员同意，并提供只分享文字的选项。
