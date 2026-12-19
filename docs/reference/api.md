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
| `POST` | `/api/auth/github/unlink` | 是 | 解除 GitHub 账号绑定 |

## 作品管理与试玩

| 方法 | 路径 | 登录 | 说明 |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/games` | 可选 | 查询已发布作品列表（支持 `q`、`category`、`tag`、`sort`、`feed`、`limit`、`offset`） |
| `POST` | `/api/games` | 会话 Cookie 或 MCP 令牌 | 上传并创建作品（`multipart/form-data`，支持草稿或直接发布） |
| `GET` | `/api/games/:slug` | 可选 | 获取单个已发布作品详情 |
| `PATCH` | `/api/games/:slug` | 是（作者） | 更新已发布作品信息或包体 |
| `DELETE` | `/api/games/:slug` | 是（作者） | 永久删除作品 |
| `POST` | `/api/games/:slug/play` | 否 | 记录一次试玩，返回 `play_count` 和可空的 `runtime_ticket` |
| `POST` | `/api/runtime-logs` | 试玩票据 | 试玩页批量提交事件，成功返回 204 |
| `GET` | `/api/my-games/:id/runtime-logs` | 是（作者） | 按作品 UUID 查询最近 20 条日志，按写入时间倒序返回 `level`、`message`、`bundle_id`、`created_at`，禁止缓存 |
| `GET` | `/api/my-games` | 是 | 获取当前创作者的全部作品（含草稿与已发布） |
| `GET` / `DELETE` | `/api/my-games/:id` | 会话 Cookie（作者） | 按 UUID 查看或删除自己的作品（含草稿） |
| `PATCH` | `/api/my-games/:id` | 会话 Cookie 或 MCP 令牌（作者） | 按 UUID 更新作品资料或包体（`multipart/form-data`） |
| `GET` | `/api/my-games/:id/cover/:file` | 是（作者） | 获取自己草稿作品的私有封面图 |

## 玩家数据

| 方法 | 路径 | 登录 | 说明 |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/dashboard/history?offset=0` | 是 | 最近游玩的已发布作品，按时间倒序每页 10 条。返回 `items` 和 `has_more`，每项包含 `game_id`、`slug`、`title`、`plays`、`last_played_at` |
| `POST` | `/api/player-data/:id` | 是 | 按作品 UUID 读写当前玩家的存档和自定义内容。请求头 `X-Games-Hub-Player` 需与当前会话的用户 UUID 相符 |

带 `X-Games-Hub-Runtime` 的登录试玩请求同时更新个人历史。玩家数据接口使用 JSON 请求体，`kind` 为 `save` 或 `custom`，`action` 为 `list`、`load`、`save` 或 `delete`。除列举外都需传入 `slot`。保存时传 `data`，更新和删除还需传入当前 `version`。版本冲突返回 409，单条内容超过 256 KiB 返回 413。数据和历史响应均禁止缓存。游戏接入示例及返回值见[云存档与游玩历史](/guide/player-data)。

## 玩家反馈

| 方法 | 路径 | 登录 | 说明 |
| :--- | :--- | :--- | :--- |
| `POST` | `/api/feedback/:game_id` | 是 | 按作品 UUID 提交，限已发布作品，成功返回 204 |
| `GET` | `/api/dashboard/feedback` | 是（作者） | 查询自己收到的反馈。可传 `game_id` 和从 0 开始的 `offset`。按时间倒序每页 20 条，返回 `items` 和 `has_more` |
| `GET` | `/api/dashboard/feedback/:id/screenshot` | 是（作者） | 按反馈 UUID 读取 PNG 截图，响应禁止缓存 |

提交请求使用 `multipart/form-data` 和请求头 `X-Games-Hub-Feedback: 1`。每个账号每 10 分钟最多提交 10 次。`description` 需要 1 至 2000 字。`kind` 为 `suggestion` 时只提交文字，为 `bug` 时必须附带 `screenshot`。截图为静态 PNG，最大 4 MiB，最长边 1600 像素，总像素不超过 100 万。前端会缩放图片并转换为 PNG。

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

## 静态资源与文档分发

| 方法 | 路径 | 说明 |
| :--- | :--- | :--- |
| `GET` | `/play-files/:id/*path` | 沙盒游戏静态资源，使用接口返回的 `play_url` 作为入口，允许沙盒跨域加载 |
| `GET` | `/covers/:file` | 已发布作品的封面图 |
| `GET` | `/docs` · `/docs/*path` | 纯静态文档站（`/docs` 自动重定向到 `/docs/`，支持干净路径与静态 404 页） |
| `GET` | `/` · `/*path` | React 单页应用（SPA）静态资源与回退路由 |

游戏列表和详情中的 `play_url` 指向具体包体和运行时版本，当前目录格式为 `/play-files/r3-<bundle_id>/`，原有 `r2-`、`r1-` 和 `v-` 版本地址仍可访问。请使用返回的完整地址，游戏内用相对路径加载资源。分享游戏时请使用 `/play/:slug`。

已发布的版本资源和公开封面可缓存一年。作品撤回后，已缓存的副本仍可能被读取。兼容旧作品 ID 的可变地址和作者私有封面使用 `no-store`。客户端支持 gzip 时，服务端会压缩传输至少 1 KiB 的文本、JSON、XML、SVG 和 WebAssembly 文件。
