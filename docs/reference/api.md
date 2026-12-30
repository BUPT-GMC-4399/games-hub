# HTTP API 速查

Games Hub 后端基于 Rust + Poem 3 提供 REST JSON 接口，登录态使用 `HttpOnly; SameSite=Lax; Path=/api` 会话 Cookie 维护。

错误响应统一返回如下 JSON 结构：

```json
{ "error": "人类可读的错误说明" }
```

## 系统与健康检查

| 方法 | 路径 | 登录 | 说明 |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/health` | 否 | 检查服务与 PostgreSQL 连通性。正常响应包含 `status`、`version`（发布标签）和 `revision`（构建提交号） |
| `POST` / `GET` | `/mcp` | 可选 | 匿名查询公开作品，Bearer MCP 令牌可管理个人作品。拒绝带 `Origin` 的请求 |

## 账号认证与个人资料

| 方法 | 路径 | 登录 | 说明 |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/auth/config` | 否 | 获取公开认证配置（GitHub OAuth 开关、注册开关、限制组织） |
| `POST` | `/api/auth/register` | 否 | 用户名密码注册 |
| `POST` | `/api/auth/login` | 否 | 用户名密码登录并签发会话 Cookie |
| `POST` | `/api/auth/logout` | 否 | 销毁当前会话并清除 Cookie |
| `GET` | `/api/auth/me` | 可选 | 获取当前登录用户（未登录返回 `{"user":null}`） |
| `PATCH` | `/api/auth/me` | 是 | 更新昵称、简介与头像色调 |
| `GET` | `/api/auth/password` | 是 | 查询当前账号是否已设置密码及 GitHub 验证状态 |
| `PATCH` | `/api/auth/password` | 是 | 设置或修改密码（成功后会使旧会话失效） |
| `PUT` / `DELETE` | `/api/auth/avatar` | 是 | 上传自定义 PNG 头像或恢复默认字母头像 |
| `GET` / `POST` | `/api/auth/mcp-tokens` | 会话 Cookie | 列出或生成个人 MCP 令牌。生成时传 `name`，仅该次响应包含完整令牌 |
| `DELETE` | `/api/auth/mcp-tokens/:id` | 会话 Cookie | 撤销自己的 MCP 令牌 |
| `GET` | `/api/avatars/:id` | 否 | 获取用户自定义头像图片 |
| `GET` | `/api/auth/github/start` | 否 | 发起 GitHub OAuth 登录或绑定跳转 |
| `GET` | `/api/auth/github/callback` | 否 | GitHub OAuth 回调处理 |
| `POST` | `/api/auth/github/link` | 是 | 确认将当前账号绑定到 GitHub |
| `POST` | `/api/auth/github/unlink` | 是 | 解绑 GitHub，停止后续同步，异步回收站点发放的仓库维护权限。站内作品保持原有发布状态。改绑其他账号时须等旧授权回收成功才能重新授权 |

## 作品管理与试玩

| 方法 | 路径 | 登录 | 说明 |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/games` | 可选 | 查询已发布作品，支持 `q`、`category`、`kind`、`tag`、`author`、`following`、`space`、`space_tag`、`sort`、`limit`、`offset` |
| `POST` | `/api/games` | 会话 Cookie 或 MCP 令牌 | 上传并创建作品（`multipart/form-data`，支持草稿或直接发布） |
| `GET` | `/api/games/:slug` | 可选 | 获取单个已发布作品详情 |
| `PATCH` | `/api/games/:slug` | 是（作者） | 更新已发布作品信息或包体 |
| `DELETE` | `/api/games/:slug` | 是（作者） | 永久删除作品 |
| `POST` | `/api/games/:slug/play` | 否 | 记录一次试玩，返回 `play_count` 和可空的 `runtime_ticket` |
| `POST` | `/api/runtime-logs` | 试玩票据 | 试玩页批量提交事件，成功返回 204 |
| `GET` | `/api/my-games/:id/runtime-logs` | 是（作者） | 按作品 UUID 查询最近 20 条日志，按写入时间倒序返回 `level`、`message`、`bundle_id`、`created_at`，禁止缓存 |
| `GET` | `/api/my-games` | 是 | 获取当前创作者的草稿和已发布作品，包含 `category` 和 `space_tags` |
| `GET` / `DELETE` | `/api/my-games/:id` | 会话 Cookie（作者） | 按 UUID 查看或删除自己的作品（含草稿） |
| `PATCH` | `/api/my-games/:id` | 会话 Cookie 或 MCP 令牌（作者） | 按 UUID 更新作品资料或包体（`multipart/form-data`） |
| `GET` | `/api/my-games/:id/cover/:file` | 是（作者） | 获取自己草稿作品的私有封面图 |
| `GET` | `/api/native/:id/:sha256` | 是 | 下载已发布的独立 Windows 游戏或网页游戏的 Windows 附件，指纹不带扩展名 |
| `GET` | `/api/showcase/:id/:file` | 视文件而定 | 读取预告片和宣传图，或登录后下载 APK。使用作品详情返回的 `file` |

### 作品分类与可见性

`GET /api/games` 省略 `category`、传空值或传 `all` 时，结果和总数都排除 AI-Slop。单独查询原型时使用 `GET /api/games?category=AI-Slop`。分类名称忽略大小写，返回统一的 `AI-Slop`。

上传和编辑表单的 `category` 字段接受 `arcade`、`action`、`puzzle`、`strategy`、`rpg`、`3d`、`rhythm`、`casual`、`other` 和 `AI-Slop`。新建时默认 `arcade`，编辑时省略该字段保留原分类。

分类与空间权限相互独立。表单中 `space_tags=normal` 表示表空间。里空间使用 `restricted`、`nsfw` 或两者的逗号分隔组合，不能与 `normal` 混用。列表默认查询表空间，具备里空间权限的用户可用 `space=private` 查询里空间，或用 `space=all` 查询两个空间。

### GitHub 作品仓库与自动发布

以下接口使用登录会话 Cookie。作者在站内上传作品，服务器保存主版本，后台按[同步范围与发布规则](/guide/uploading-games#自动发布-github-release)自动发布到组织私有仓库。

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `GET` | `/api/github/game-repository` | 查询当前作者的作品仓库状态 |
| `GET` | `/api/my-games/:id/github-release` | 按作品 UUID 查询当前版本的同步状态、发布链接和站内回滚能力 |
| `POST` | `/api/my-games/:id/rollback` | 使用服务器保存的文件回滚到七天内可用的上一版包体，成功返回 204 |

**作品同步状态**包含 `status`、`release_url`（Release 链接或 `null`）和 `can_rollback`（布尔值，表示能否在站内回滚）。`status` 取值为 `inactive`（当前无需同步）、`pending`（等待发布）、`retrying`（失败后自动重试）或 `published`（已发布）。即使状态为 `published`，组织外作者的 `release_url` 仍为 `null`。

**仓库状态**包含 `status`、`full_name`（`组织/仓库名` 或 `null`）和 `available`（布尔值，仅 `ready` 时为 `true`）。维护权限邀请待接受时，后台仍可发布 Release。

| `status` | 含义与处理 |
| --- | --- |
| `unlinked` | 请先绑定 GitHub 账号 |
| `disabled` | 站点未启用同步，仍可在站内上传文件 |
| `ineligible` | 尚未满足建仓条件，请先保存作品 |
| `pending` | 正在准备仓库或授权 |
| `invited` | 请在 GitHub 接受仓库维护邀请 |
| `expired` | 邀请已失效，后台会自动处理 |
| `ready` | 仓库和维护权限已就绪 |
| `restricted` | 当前账号不是目标组织的活跃成员，作品可同步，`full_name` 为 `null`，不授予维护权限 |
| `conflict` | 仓库归属或名称冲突，或维护权限已被撤销，请联系管理员 |
| `failed` | 建仓或授权失败，后台会重试，持续失败时请联系管理员 |

## 活动与 Game Jam

活动和作品均用 UUID 标识。报名、投稿和管理操作使用登录会话 Cookie。页面操作见[活动指南](/guide/events)。

| 方法 | 路径 | 权限 | 说明 |
| --- | --- | --- | --- |
| `GET` | `/api/events` | 公开 | 已发布的活动数组，依次展示进行中、即将开始、已结束的活动 |
| `GET` | `/api/events/:id` | 公开 | 已发布活动详情、公开投稿 `submissions` 和当前用户投稿的 `my_game_id`，无投稿时为 `null` |
| `PUT` / `DELETE` | `/api/events/:id/join` | 登录 | 报名或取消报名。须在截止前操作，取消前先撤回投稿 |
| `PUT` / `DELETE` | `/api/events/:id/submission` | 已报名 | 提交或更换作品时传 `{"game_id":"作品 UUID"}`，撤回时使用 `DELETE` |
| `GET` / `POST` | `/api/admin/events` | 管理员 | 列出全部活动（含草稿）或创建活动 |
| `GET` / `PUT` / `DELETE` | `/api/admin/events/:id` | 管理员 | 读取含报名名单的详情、完整更新活动或删除活动 |
| `DELETE` | `/api/admin/events/:id/submissions/:game_id` | 管理员 | 按作品 UUID 移除公开投稿，保留报名和原游戏 |
| `DELETE` | `/api/admin/events/:id/participants/:user_id/submission` | 管理员 | 按报名者 UUID 移除隐藏投稿。投稿已公开或不存在时返回 404 |

创建和更新活动使用相同的 JSON 请求体，成功返回 `{"id":"活动 UUID"}`。其余写操作成功返回 204。

```json
{
  "kind": "game_jam",
  "title": "周末 48 小时 Game Jam",
  "theme": "只用一个按键",
  "description": "在两天内完成一款游戏。",
  "rules": "请在作品介绍中列出团队成员。",
  "starts_at": "2027-01-08T10:00:00Z",
  "ends_at": "2027-01-10T10:00:00Z",
  "published": false
}
```

`kind` 为 `game_jam` 或 `event`（社区活动）。名称为 1 至 80 字，主题最多 120 字，介绍和规则各最多 5000 字。没有主题、介绍或规则时传空字符串。时间需带时区，结束时间必须晚于开始时间。`published=false` 表示草稿，撤回发布会保留报名和投稿。

列表和详情还包含 `id`、`phase`（`upcoming`、`active`、`ended`）、`participant_count`、`submission_count` 和 `joined`。投稿列表和数量只计入当前已发布的表空间作品。仅管理员详情返回 `participants`，每项含 `user_id`、`username`、`display_name`、`joined_at` 和 `hidden_submission`。

Game Jam 投稿要求 `starts_at ≤ 当前时间 < ends_at`，每人限一件本人已发布的表空间作品。社区活动只接受报名。活动已有投稿时，不能改为社区活动或把开始时间推迟到未来。未登录返回 401，缺少管理员权限返回 403，访问未公开活动的公开接口返回 404。投稿作品不符合要求返回 400，未报名或超出时间窗口返回 409。

## 玩家数据

| 方法 | 路径 | 登录 | 说明 |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/dashboard/history?offset=0` | 是 | 最近游玩的已发布作品，按时间倒序每页 10 条。返回 `items` 和 `has_more`，每项包含 `game_id`、`slug`、`title`、`plays`、`last_played_at` |
| `POST` | `/api/player-data/:id` | 按操作 | `:id` 是已发布游戏的 UUID。读取公开列表和详情允许匿名访问，其余操作需要登录 |

带 `X-Games-Hub-Runtime` 的登录试玩请求同时更新个人历史。玩家数据请求体使用 JSON，响应和历史记录禁止缓存。登录请求的 `X-Games-Hub-Player` 必须与会话的用户 UUID 相符。省略该请求头时仅允许以访客身份读取公开作品。游戏应通过[玩家数据 SDK](/guide/player-data)调用，由试玩页绑定游戏和账号。SDK 的 `local` 操作只在浏览器执行，不发送给 HTTP 接口。

### 私有存档和自定义内容

`kind` 为 `save` 或 `custom`，`action` 为 `list`、`load`、`save` 或 `delete`。除列举外都需传入 `slot`。保存时传 `data`，更新和删除还需传入当前 `version`。版本冲突返回 409，单条内容超过 256 KiB 或请求超过 258 KiB 返回 413。每账号每个游戏的两种类型各限 32 条。

### 公开题库和回放

试玩页仅在玩家确认 `publish` 或 `delete` 后附加 `X-Games-Hub-Share-Confirmed: 1`。这两种共享操作缺少该标记时返回 403，请刷新旧版试玩页。该标记用于识别支持确认流程的试玩页，不能替代登录校验或录音授权。私有存档的删除操作无需该标记。

所有请求都包含 `kind: "shared"`、`category` 和 `action`。题库使用 `category: "deck"`，每账号每游戏最多公开 20 本，每本 128 KiB。回放使用 `category: "replay"`，最多公开 5 份，每份 1 MiB。公开快照独立于私有条目，发布后不可就地修改，删除会释放名额。

| action | 其他字段 | 响应 |
| --- | --- | --- |
| `list` | `offset` 可选，非负整数，默认 0 | `{ items, more, used, limit }`，按创建时间倒序每页最多 50 项，仅含元数据。下一页偏移量增加本次返回的条数 |
| `load` | `id` 为公开作品 UUID | `{ item, data }` |
| `publish` | `title`、`data`，发布回放还需要 `playerId` | `{ item }` |
| `delete` | `id`，仅发布者可操作 | `{ removed: true }` |
| `remember` | 仅限回放，传 `playerId` | `{ remembered: true }`，保存参局凭据，不发布内容 |

元数据 `item` 包含 `id`、`title`、`createdAt` 和 `mine`。列表的 `more` 表示还有下一页，`used` 和 `limit` 是当前账号在该分类的使用量与上限。访客的 `used` 为 0、`mine` 为假。

标题去除首尾空白后为 1 到 60 个字符，限单行并排除控制字符和双向控制符。`data` 必须是 JSON 对象，按紧凑 JSON 的 UTF-8 字节计量。对象和数组合计最多嵌套 16 层，任意层级不能含有 `__proto__`、`prototype`、`constructor`、`playerId`、`userId`、`player_id`、`user_id` 这些键。编码后的媒体也计入容量。完整共享请求最多 1 MiB 加 4096 字节。

顶层的 `playerId` 是本游戏[联机连接](/multiplayer/)的 `ready.player_id`，须与当前账号成功建房或加入的记录相符。详见[参局凭据](/guide/player-data#参局凭据)。它不属于公开内容。

缺少登录会话时受限操作返回 401，账号不一致或缺少有效参局凭据返回 403。作品不存在、已下架或尝试删除他人的条目返回 404。同一账号在同一游戏和分类下重复发布相同数据或已达配额返回 409。数据超出容量返回 413。

## 玩家反馈

| 方法 | 路径 | 登录 | 说明 |
| :--- | :--- | :--- | :--- |
| `POST` | `/api/feedback/:game_id` | 是 | 按作品 UUID 提交，限当前用户可见的已发布作品，成功返回 204 |
| `GET` | `/api/dashboard/feedback` | 是（作者） | 查询自己收到的反馈。可传 `game_id` 和从 0 开始的 `offset`。按时间倒序每页 20 条，返回 `items` 和 `has_more` |
| `GET` | `/api/dashboard/feedback/:id/screenshot` | 是（作者） | 按反馈 UUID 读取 PNG 截图，响应禁止缓存 |

提交请求使用 `multipart/form-data` 和请求头 `X-Games-Hub-Feedback: 1`。每个账号每 10 分钟最多提交 10 次。`description` 需要 1 至 2000 字。`kind` 为 `suggestion` 时只提交文字，为 `bug` 时必须附带 `screenshot`。截图为静态 PNG，最大 4 MiB，最长边 1600 像素，总像素不超过 100 万。前端会缩放图片并转换为 PNG。

AI-Slop 仅接受 `kind=suggestion`。提交 `kind=bug` 返回 403。作品转为草稿或当前用户没有对应空间权限时返回 404。作者仍可查看作品改分类前收到的反馈和截图。

## 试玩日志

试玩计数请求的 `X-Games-Hub-Runtime` 头传入当前 `play_url` 的版本目录名（如 `r3-<bundle_id>`）时，服务端可以签发对应包体的短期票据。票据只保留在主页面，不传入游戏。票据有效期一小时，每次试玩最多上报 20 条。服务器重启、包体替换或作品下架后停止接收。

提交事件时将票据放入 `X-Games-Hub-Runtime` 头，请求体为最多 8 KiB 的 JSON 数组。每项含 `kind`，可附带 `exception`、`file`、`line`、`column`。服务器按固定事件类型生成说明，详见[第一人称视角与运行日志](/guide/sandbox-and-security#第一人称视角与运行日志)。

## 游戏联机

| 方法 | 路径 | 登录 | 说明 |
| :--- | :--- | :--- | :--- |
| `POST` | `/api/games/:slug/multiplayer-ticket` | 是 | 返回配对的 `ticket` 和 `voice_ticket`，各自一次性使用，30 秒内有效。须带同源请求头 `x-games-hub-multiplayer: 1`，仅将 `ticket` 交给游戏 |
| `GET` | `/multiplayer/ws` | 票据鉴权 | 升级为 WebSocket 联机连接（须来自 `Origin: null` 沙盒 iframe） |
| `GET` | `/multiplayer/voice` | 语音票据鉴权 | 试玩页专用 WebSocket，校验 Origin 与 Host，跟随配对的游戏连接进出房间，详见[房间语音](/multiplayer/#房间语音) |

## 社交互动、看板与管理

| 方法 | 路径 | 登录 | 说明 |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/dashboard` | 是 | 获取创作者看板汇总指标与近期动态 |
| `POST` | `/api/games/:slug/like` | 是 | 切换点赞状态 |
| `GET` | `/api/games/:slug/comments` | 否 | 获取作品评论列表 |
| `POST` | `/api/games/:slug/comments` | 是 | 发表作品评论 |
| `DELETE` | `/api/comments/:id` | 是（评论者或作品作者） | 删除指定评论 |
| `GET` | `/api/users/:username` | 可选 | 获取创作者公开主页统计、作品集与点赞列表 |
| `POST` | `/api/users/:username/follow` | 是 | 切换关注创作者状态 |
| `GET` / `PATCH` | `/api/admin/settings` | 管理员 | 读取或更新站点 GitHub OAuth 等配置 |
| `GET` | `/api/admin/users` | 管理员 | 查看站点用户列表 |
| `PATCH` | `/api/admin/users/:id/role` | 管理员 | 调整用户管理员角色 |

## 上传配置与组织仓库

| 方法 | 路径 | 权限 | 用途 |
| --- | --- | --- | --- |
| GET | `/api/upload-limits` | 公开 | 获取[当前容量设置](/reference/deployment#上传容量)，体积单位为 MiB |
| POST / DELETE | `/api/github/org-repository` | 已绑定 GitHub 的用户 | 创建并关联作者的公开仓库（POST 需传 `X-Games-Hub-Repository: 1` 请求头），或解除关联 |
| GET / PUT / DELETE | `/api/admin/users/:id/org-repository` | 管理员 | 查询关联、传 `{"repository":"组织/仓库"}` 关联已有公开仓库或解除关联 |
| GET | `/api/github/org-repository/entries` | 已关联的作者 | 枚举默认分支可选 HTML 路径 |
| GET | `/api/my-games/:id/org-source` | 作者 | 查询组织、仓库、当前路径、提交、同步开关和最近检查结果 |
| POST | `/api/my-games/:id/org-source` | 作者 | 传 `{"path":"demo/index.html","auto_sync":true}` 拉取并发布 |
| PATCH | `/api/my-games/:id/org-source` | 作者 | 传 `{"auto_sync":false}` 暂停或改用 `true` 启用当前版本的同步 |
| POST | `/api/github/org-webhook` | GitHub App 签名 | 将默认分支推送加入复查队列，返回 202 |
| POST | `/api/my-games/:id/rollback` | 作者 | 重新发布七天内的上一个版本，自动同步保持关闭 |

## 静态资源与文档分发

| 方法 | 路径 | 说明 |
| :--- | :--- | :--- |
| `GET` | `/play-files/:id/*path` | 沙盒游戏静态资源，使用接口返回的 `play_url` 作为入口，允许沙盒跨域加载 |
| `GET` | `/covers/:file` | 已发布作品的封面图 |
| `GET` | `/docs` · `/docs/*path` | 纯静态文档站（`/docs` 自动重定向到 `/docs/`，支持干净路径与静态 404 页） |
| `GET` | `/` · `/*path` | React 单页应用（SPA）静态资源与回退路由 |

网页游戏的 `play_url` 指向具体包体和运行时版本。请使用返回的完整地址，游戏内用相对路径加载资源。分享游戏时请使用 `/play/:slug`。

创建或编辑作品时，使用 `multipart/form-data` 的 `game_file` 上传主文件。网页游戏可用 `windows_file` 同时上传或单独替换 EXE。省略该字段保留现有附件，传 `remove_windows=true` 移除附件。没有网页包时只传 EXE 会创建独立 Windows 游戏。

通过 `game_file` 上传的 HTML、ZIP 原文件和 EXE，以及 Windows 附件（`windows_file`）和封面图（`cover_file`）默认均无单文件大小上限。ZIP 解压后默认最多 1000 个文件，总大小不超过 2 GiB。实际限制由 `GET /api/upload-limits` 返回，`null` 表示不设该项上限。

使用 `game_html_gzip` 代替 `game_file` 传输压缩后的 HTML 时，解压后默认不得超过 120 MiB。更大的 HTML 请用 `game_file` 直接上传原件，网页端会[自动切换](/guide/uploading-games#体积与数量上限)。

附带 EXE 的网页作品保留 `single_html` 或 `zip_bundle` 类型，另返回 `windows_entry_file`（小写 SHA-256 加 `.exe`）和 `windows_size_bytes`。独立 Windows 作品使用 `kind=windows_exe`、`entry_file` 和 `file_size_bytes`，没有网页试玩地址。按 `kind=windows_exe` 筛选时包含这两种可下载作品。

同一表单还接受下列可选字段，容量按默认值列出。编辑时省略字段会保留已有值，传入空文本会清空相应说明。

| 字段 | 值 | 替换或移除 |
| --- | --- | --- |
| `android_file` | 单个 APK，最大 80 MiB | 重新上传替换，传 `remove_android=true` 移除 |
| `trailer_file` | 单个 MP4，最大 80 MiB | 重新上传替换，传 `remove_trailer=true` 移除 |
| `screenshot_file` | PNG、JPG、WebP，每张最大 5 MiB，最多保留 8 张 | 重复传入可追加多张，按 `remove_screenshot=<file>` 逐张移除，先移除后追加 |
| `release_version` | 单行文本，最多 40 字 | 展示版本号 |
| `release_notes` | 最多 2000 字 | 当前版本更新说明 |
| `requirements` | 最多 1000 字 | 设备要求和兼容性说明 |

作品列表和详情返回 `has_android`。详情的 `showcase` 包含 `android`、`trailer`、`screenshots` 数组以及以上三个文本字段。单个文件以 `{file, size, sha256}` 表示，大小单位为字节。缺少 APK 或视频时对应属性为 `null`。用 `/api/showcase/:id/:file` 访问文件，支持单段字节范围请求（206，范围无效返回 416）。

素材可见性跟随作品，草稿仅作者可预览。APK 需要登录且作品已发布。移除或替换后旧地址失效。不能在同一次请求中移除又替换同一个 APK 或视频。网页包回滚不改变这些字段。

已发布的版本资源和公开封面可缓存一年。作品撤回后，已缓存的副本仍可能被读取。兼容旧作品 ID 的可变地址和作者私有封面使用 `no-store`。客户端支持 gzip 时，服务端会压缩传输至少 1 KiB 的文本、JSON、XML、SVG 和 WebAssembly 文件。
