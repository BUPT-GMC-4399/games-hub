# Games Hub · 网页游戏共建站

[![CI](https://github.com/BUPT-GMC-4399/games-hub/actions/workflows/ci.yml/badge.svg)](https://github.com/BUPT-GMC-4399/games-hub/actions/workflows/ci.yml)
[![在线体验](https://img.shields.io/badge/%E5%9C%A8%E7%BA%BF%E4%BD%93%E9%AA%8C-games.luty.tech-7C3AED)](https://games.luty.tech)

**Games Hub** 是一个面向网页端独立游戏创作者的共建集成与试玩社区。创作者注册后可直接上传单文件 HTML 或多文件 ZIP 工程（支持 Canvas、Three.js、Phaser、Godot、Unity WebGL 等），即传即生成隔离沙盒试玩页，并提供点赞、评论、关注与创作者主页等社区互动功能。

在线访问：**[https://games.luty.tech](https://games.luty.tech)** · 文档中心：**[https://games.luty.tech/docs/](https://games.luty.tech/docs/)**

## 功能特性

- **多格式即传即玩**：支持单文件 `.html` / `.htm`（最大 40 MiB）与多文件 `.zip` 工程包（最大 80 MiB），上传时自动校验并剥离单层顶层目录、定位 `index.html`，支持自定义封面或自动生成街机风 SVG 封面。
- **沙盒安全试玩**：所有第三方作品均在禁用 `allow-same-origin` 的隔离 `<iframe>` 沙盒中运行，配合重开、影院宽屏与全屏模式，兼顾游玩体验与主站账号安全。
- **创作者社区**：内置 Argon2id 密码哈希与 HttpOnly Cookie 会话认证，支持作品点赞、评论互动（含作者评论管理）、创作者关注、「我的关注」订阅流及个人主页资料编辑。
- **开箱内置示例**：首次空库启动自动初始化 2 款可立即试玩的单 HTML 小游戏（《霓虹漂移》与《轨道节拍》）。

## 参与贡献

欢迎提交合并请求。完整的分支、提交信息与检查命令见 [CONTRIBUTING.md](CONTRIBUTING.md)；多人改造路线图、待认领任务列表与个人进展记录见 [docs/roadmap/index.md](docs/roadmap/index.md)（在线文档：`/docs/roadmap/`）。

- `main` 已受保护，禁止直接推送，所有改动需通过 PR 并等待 `CI Gate` 通过。
- 非 Org Owner 的新成员需要 maintainer 将其加入 `developers` team，才能获得仓库 Write 权限。
- `v*` 标签仅 `maintainers` team 可创建、更新和删除；生产部署需 `production` 环境审批。

## 技术栈

| 层级 | 技术选型 |
| :--- | :--- |
| **后端接口** | Rust（2024 版）· Poem 3 · SQLx 0.8 · Tokio · Argon2id |
| **数据库** | PostgreSQL 16（`postgres:16-alpine`），启动时自动执行内置 SQL 迁移 |
| **前端界面** | React 19 · TypeScript · Vite 6 · Tailwind CSS v4 · Lucide 图标库 |
| **文档站点** | VitePress 纯静态文档（构建后并入 `dist/docs`，随主站一体化部署于 `/docs/`） |
| **构建与部署** | `x86_64-unknown-linux-musl` 静态二进制 · `FROM scratch` 极简镜像 · Docker Compose · Traefik v3 HTTPS |

## 项目结构

```text
games-hub/
├── backend/                     # Rust + Poem 3 后端服务
│   ├── migrations/              # PostgreSQL 数据库迁移脚本
│   └── src/                     # 认证、游戏上传/沙盒分发、社交、内置示例与服务入口
├── frontend/                    # React + TypeScript + Vite 前端应用
│   └── src/
│       ├── api.ts               # 强类型接口客户端与领域模型
│       ├── components/          # 导航栏、游戏卡片、登录与上传弹窗
│       └── pages/               # 广场探索、沙盒试玩、创作者主页
├── docs/                        # VitePress 纯静态文档站（随主站部署于 /docs/）
├── deploy/                      # 生产环境极简镜像配置、服务编排文件与部署脚本
├── .github/workflows/           # 合并请求持续集成门禁（ci.yml）与标签自动发布（release-deploy.yml）
└── docker-compose.yml           # 本地开发用 PostgreSQL 编排文件
```

## 快速开始

### 前置依赖

- **Rust** `1.97.1`（含 `cargo`）
- **Node.js** `22`（含 `npm`）
- **Docker** 与 **Docker Compose**（用于启动本地 PostgreSQL 16）

### 本地运行

1. **克隆仓库并启动本地数据库**

   ```bash
   git clone https://github.com/BUPT-GMC-4399/games-hub.git
   cd games-hub
   docker compose up -d
   ```

2. **启动 Rust 后端**（默认监听 `http://127.0.0.1:8080`，首次启动自动执行迁移并写入示例作品）

   Linux / macOS：

   ```bash
   cd backend
   DATABASE_URL="postgres://games_hub:games_hub_dev_password@127.0.0.1:5432/games_hub" cargo run
   ```

   Windows PowerShell：

   ```powershell
   cd backend
   $env:DATABASE_URL = "postgres://games_hub:games_hub_dev_password@127.0.0.1:5432/games_hub"
   cargo run
   ```

3. **启动 Vite 前端开发服务**（监听 `http://127.0.0.1:5173`，已内置 `/api`、`/play-files`、`/covers` 反向代理）

   ```bash
   cd frontend
   npm ci
   npm run dev
   ```

> [!TIP]
> 生产模式下后端直接托管 `frontend/dist` 与 `dist/docs` 静态产物，无需额外部署独立 Nginx。本地预览或构建文档可在 `docs/` 下执行 `npm ci && npm run dev` 或 `npm run build`。

### 环境变量

| 变量 | 默认值 | 说明 |
| :--- | :--- | :--- |
| `DATABASE_URL` | *必填* | PostgreSQL 数据库连接字符串 |
| `PORT` | `8080` | HTTP 服务监听端口 |
| `DATA_DIR` | `./data` | 游戏解压产物（`games/`）与封面图（`covers/`）存储目录 |
| `FRONTEND_DIR` | `../frontend/dist` | 前端构建产物目录 |
| `DOCS_DIR` | `<FRONTEND_DIR>/docs` | 可选覆盖纯静态文档产物目录（生产默认位于 `/dist/docs`） |
| `COOKIE_SECURE` | `false` | 是否为会话 Cookie 启用 `Secure` 属性（生产 HTTPS 下为 `true`） |
| `MCP_ALLOWED_HOST` | *未设置* | 额外允许接入 `/mcp` 的主机名，例如 `games.example.com`。本地回环地址始终允许，生产 Compose 使用 `APP_DOMAIN`。 |
| `RUST_LOG` | `info` | `tracing` 日志输出级别 |

## 安全与沙盒边界

> [!IMPORTANT]
> Games Hub 托管来自社区用户的任意 HTML/JS 作品，以下安全边界为硬性约束：

- **沙盒隔离**：游戏试玩容器使用 `sandbox="allow-scripts allow-pointer-lock allow-forms allow-downloads"`，**禁用 `allow-same-origin`**，防止第三方脚本访问主站 DOM 或携带用户 Cookie 调用 `/api/*`；`/play-files/*` 响应头携带 `Access-Control-Allow-Origin: *`，保证沙盒内相对资源、ES 模块与 WASM 正常加载。
- **会话隔离**：会话令牌以 SHA-256 摘要入库，Cookie 固定设置为 `HttpOnly; SameSite=Lax; Path=/api`。
- **上传防护**：单 HTML ≤ 40 MiB、ZIP ≤ 80 MiB、解压总计 ≤ 120 MiB、文件数 ≤ 1000、封面图 ≤ 5 MiB。浏览器可无损压缩 HTML 后上传，服务器按原始 HTML 大小校验。ZIP 解包拒绝路径穿越（Zip Slip）与符号链接。

## 核心接口概览

| 分组 | 接口 | 说明 |
| :--- | :--- | :--- |
| 健康检查 | `GET /api/health` | 检查服务与 PostgreSQL 连通性 |
| 账号认证 | `POST /api/auth/{register,login,logout}` · `GET / PATCH /api/auth/me` | 注册、登录、登出、当前用户与资料更新 |
| 作品管理 | `GET / POST /api/games` · `GET / PATCH / DELETE /api/games/:slug` · `POST /api/games/:slug/play` | 筛选列表、上传/更新/删除作品与游玩计数 |
| 游戏联机 | `POST /api/games/:slug/multiplayer-ticket` · `GET /multiplayer/ws` | 试玩联机票据与 WebSocket 房间 |
| 社交互动 | `POST /api/games/:slug/like` · `GET / POST /api/games/:slug/comments` · `DELETE /api/comments/:id` | 点赞、评论与评论管理 |
| 创作者主页 | `GET /api/users/:username` · `POST /api/users/:username/follow` | 主页统计、作品集与关注切换 |
| 静态分发 | `GET /play-files/:id/*path` · `GET /covers/:file` | 沙盒游戏静态资源与封面图分发 |

## 游戏联机

把 [双人井字棋](examples/multiplayer-tic-tac-toe.html) 作为单 HTML 作品上传并发布。双方登录 Games Hub 后打开同一个作品，一人建房并分享房间码，另一人输码加入。游戏代码负责回合、落子和胜负，Games Hub 负责管理房间和转发消息。

### 接入方式

1. 在沙盒游戏中创建 `MessageChannel`，使用 `window.parent.postMessage({ type: 'games-hub:multiplayer-ticket' }, '*', [channel.port2])`。先在 `channel.port1` 上监听回复。试玩页通过该端口返回 `{ ok: true, url, ticket }` 或 `{ ok: false, error }`。
2. 打开返回的 WebSocket `url`，连接后先发 `{"type":"connect","ticket":"…"}`。票据限当前作品、30 秒内有效、只能使用一次。收到 `{"type":"ready","player_id":"…"}` 后即可操作房间。`player_id` 是本次连接的标识。
3. 使用下表的 JSON 消息操作房间。

| 游戏发送 | 服务端行为 |
| :--- | :--- |
| `{"type":"create","max_players":2}` | 创建房间，容量可选 2–4 人 |
| `{"type":"join","code":"ABCD2345"}` | 加入当前作品下的房间 |
| `{"type":"send","payload":{"move":4}}` | 向房内所有玩家（含发送者）广播 `{"type":"message","from":"…","payload":{"move":4}}` |
| `{"type":"leave"}` | 离开房间，向当前连接返回 `{"type":"left"}` |

建房、加入和成员变动时，房内玩家会收到 `{"type":"room","code":"ABCD2345","members":["…"],"max_players":2}`。失败时会收到 `{"type":"error","code":"…"}`。每条客户端 JSON 消息最多 8 KiB，每条连接每秒最多 60 条消息。

房间状态存在当前服务进程中。断线视为离房，最后一名玩家离开后房间关闭，服务重启时现有对局结束。

## MCP 接入

Games Hub 的 **Streamable HTTP** MCP 支持匿名检索公开作品。要上传或编辑个人作品，在「个人配置」生成 MCP 令牌，并在客户端设置 `Authorization: Bearer <令牌>`。本地使用 `http://127.0.0.1:8080/mcp`，部署后使用 `https://<站点域名>/mcp`。完整参数见 [MCP 接入文档](docs/mcp/index.md)。

| 工具 | 参数 | 返回 |
| :--- | :--- | :--- |
| `search_games` | 可选 `q`（关键词）、`category`、`limit`（默认 24，最多 60）、`offset` | 已发布作品及匹配总数 |
| `get_game` | `slug`（作品标识，由搜索返回） | 单个已发布作品的介绍、作者和试玩页路径 |
| `list_my_games` / `get_my_game` | 令牌，查看详情时传 `game_id` | 自己的作品列表或详情，包含草稿 |
| `upload_game` / `update_my_game` | 令牌和作品字段，编辑时传 `game_id` | 上传 HTML、ZIP 和封面，编辑作品资料或变更发布状态 |

将返回的 `play_page`（如 `/play/neon-drift`）与 MCP URL 的协议和域名（含端口）组合，即可打开站内试玩页。本地开发时在 Vite 地址 `http://127.0.0.1:5173` 下打开该路径。

## 发布与部署

生产环境采用基于 `v*` 版本标签的自动化发布流程（详见 [`.github/workflows/release-deploy.yml`](.github/workflows/release-deploy.yml)）：

> [!IMPORTANT]
> `v*` 标签仅 `maintainers` 团队成员可创建、更新和删除；普通贡献者合入 `main` 即可，无需打标签。

1. 在 `main` 分支最新提交上打语义化版本标签并推送：

   ```bash
   git tag v0.2.0
   git push origin v0.2.0
   ```

2. GitHub Actions 自动校验标签位于 `origin/main` 分支历史中，依次执行后端测试与前端构建、编译静态 `x86_64-unknown-linux-musl` 二进制并打包发布产物、创建 GitHub 发行版，随后推送至目标服务器执行受限原子部署与健康检查。

3. 部署 job 会等待 `production` environment 审批（`maintainers` team），审批通过后才执行服务器部署与健康检查。

> [!NOTE]
> 生产容器基于 `FROM scratch` 镜像与预置 `postgres:16-alpine` 运行，并通过 Traefik v3 自动签发与续期 Let's Encrypt HTTPS 证书。
> 部署时按允许的最慢上传速率估算整份请求的传输时间，给 Traefik HTTPS 入口的 `transport.respondingTimeouts.readTimeout` 留出余量。请求可能同时包含 80 MiB ZIP 和 5 MiB 封面。

> [!TIP]
> 回滚：在 Actions 手动运行 `Release & Deploy Games Hub`，选择历史 `v*` 标签作为运行 ref，并审批 `production` 环境。
