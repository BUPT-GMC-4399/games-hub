# 云存档、自定义内容与游玩历史

登录后打开任意已发布游戏，Games Hub 会在「我的看板 → 游玩历史」记录最近游玩时间和累计进入次数。每个游戏显示一行，按最近游玩时间排序。点击「继续游玩」可再次打开游戏。重开当前画面不会增加次数。游客可以试玩，平台只统计作品的总访问量。

点击「存档与自定义内容」可以查看、导出或删除数据。导入 JSON 时选择一个新名称，已存在的同名数据会受到保护。数据按账号和作品保存，作品更新后仍可读取。下架后暂时隐藏，永久删除作品会一并删除数据。

## 游戏接入

游戏决定要保存哪些进度、何时保存、如何恢复。上传仓库里的 `examples/player-data.html` 可验证关卡进度和配色的跨设备同步。已有游戏可在自己的入口 HTML 中加载以下脚本。

```html
<script src="/games-hub-player.js"></script>
```

脚本提供两组异步方法。`GamesHubPlayer.saves` 用于关卡、背包等进度，`GamesHubPlayer.custom` 用于玩家创建的地图、配色或配置。两类数据可以使用相同名称。每个账号在每个游戏中每类最多 32 条，每条序列化后最多 256 KiB。名称长度为 1 到 64 个字符，不能包含控制字符或首尾空白。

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

游戏通过一次性消息端口向试玩页申请读写。主页面绑定当前作品和登录账号，沙盒无法通过该接口指定其他作品、读取游玩历史或取得会话凭证。当前游戏的脚本可以读取其名下的数据，请勿导入密码、令牌或个人隐私信息。
