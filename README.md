# Games Hub · 网页游戏共建站

<img src="frontend/src/assets/games-hub-icon.png" width="72" alt="Games Hub 图标">

[![CI](https://github.com/BUPT-GMC-4399/games-hub/actions/workflows/ci.yml/badge.svg)](https://github.com/BUPT-GMC-4399/games-hub/actions/workflows/ci.yml)
[![在线体验](https://img.shields.io/badge/%E5%9C%A8%E7%BA%BF%E4%BD%93%E9%AA%8C-games.luty.tech-7C3AED)](https://games.luty.tech)

**Games Hub** 是面向网页游戏创作者的发布与试玩社区。将可在浏览器运行的游戏上传到站点，就能发布可分享的沙盒试玩页。

[在线试玩](https://games.luty.tech) · [文档中心](https://games.luty.tech/docs/) · [贡献指南](CONTRIBUTING.md) · [路线图与任务认领](docs/roadmap/index.md)

## 功能特性

- **上传与发布**。网页端接受单文件 `.html` / `.htm`（最大 40 MiB）、静态 `.zip` 工程包或独立 Windows `.exe`（后两种最大 80 MiB）。同一作品页可提供网页试玩、Windows EXE 和 Android APK 下载。创作者可添加预告片、截图、版本说明和运行要求。登录玩家也可从桌面游戏库下载 Windows 版。[上传与打包规范](docs/guide/uploading-games.md) · [引擎导出指南](docs/guide/engines-and-export.md)
- **自动发布 GitHub Release**。服务器保存游戏主版本。启用同步后，后台为已绑定 GitHub 且有作品的作者在组织内创建与站内用户名同名的私有仓库，自动同步已发布表空间作品的网页包、EXE 和 APK，包括已有作品。仅组织成员可访问 GitHub 上的版本。草稿和里空间作品不上传。[同步范围与回滚](docs/guide/uploading-games.md#自动发布-github-release) · [发布 Skill](.agents/README.md#发布-skill)
- **AI-Slop 专区**。上传或编辑时，创作者可以将主要由 AI 生成、迭代较少的原型放入 `/ai-slop`。专区独立于游戏广场，允许提交建议，关闭 Bug 报告。
- **活动与 Game Jam**。在 `/events` 浏览活动和报名，Game Jam 进行期间可提交、替换和撤回本人的公开作品。管理员可在 `/admin/events` 编辑活动、管理发布状态、查看报名名单和移除投稿。[活动组织指南](docs/guide/events.md)
- **玩家数据**。登录后在「我的看板 → 游玩历史」继续游玩、导入导出个人存档和自定义内容。游戏可使用同一套[玩家数据接口](docs/guide/player-data.md)保存本机草稿，并让玩家主动公开题库与对局回放。个人存档的用法见[单文件示例](examples/player-data.html)。
- **沙盒试玩与联机**。按 F11 切换全屏，按 <kbd>Shift</kbd> + <kbd>&#96;</kbd> 打开控制台，向作者提交建议或附截图的 Bug 报告。作者在「我的看板 → 玩家反馈」查看。平台的 2–8 人 WebSocket 房间支持语音，玩家可选择仅收听或开麦。[联机接入指南](docs/multiplayer/index.md)
- **创作者社区**。玩家可点赞、评论和关注创作者。作者可以管理作品评论，在「我的看板」查看作品统计，在「个人配置」编辑资料。站点启用 GitHub OAuth 后也可使用 GitHub 登录。[使用指南](docs/guide/getting-started.md)
- **MCP**。匿名搜索已发布作品，或凭个人 MCP 令牌上传、编辑和发布自己的作品。[MCP 接入说明](docs/mcp/index.md)

## 技术栈

| 层级 | 技术选型 |
| :--- | :--- |
| **后端接口** | Rust（2024 版）· Poem 3 · SQLx 0.8 · Tokio · Argon2id |
| **数据库** | PostgreSQL 16（`postgres:16-alpine`），启动时自动执行内置 SQL 迁移 |
| **前端界面** | React 19 · TypeScript · Vite 8 · Tailwind CSS v4 · Lucide 图标库 |
| **文档站点** | VitePress 纯静态文档（构建后并入 `dist/docs`，随主站一体化部署于 `/docs/`） |
| **构建与部署** | `x86_64-unknown-linux-musl` 静态二进制 · `FROM scratch` 极简镜像 · Docker Compose · Traefik v3 HTTPS |

## 项目结构

```text
games-hub/
├── backend/                     # Rust + Poem 3 后端服务
│   ├── migrations/              # PostgreSQL 数据库迁移脚本
│   └── src/                     # 认证、作品管理、GitHub 自动发布、联机、MCP 与社交
├── frontend/                    # React + TypeScript + Vite 前端应用
│   └── src/
│       ├── api.ts               # 强类型接口客户端与领域模型
│       ├── components/          # 导航栏、游戏卡片、登录与上传弹窗
│       └── pages/               # 广场、试玩、创作者主页与作品管理
├── docs/                        # VitePress 纯静态文档站（随主站部署于 /docs/）
├── examples/                    # 可直接上传试玩的联机示例
├── catalog/                     # 多游戏目录清单、JSON Schema 与子仓库发布模板
├── deploy/                      # 生产部署配置、脚本与独立游戏后端接入模板
├── .agents/                     # 开发与发布规则，以及用于发布作品的 Skill 子模块
├── .github/workflows/           # 合并请求持续集成门禁（ci.yml）与标签自动发布（release-deploy.yml）
└── docker-compose.yml           # 本地开发用 PostgreSQL 编排文件
```

## 快速开始

### 前置依赖

- **Rust** `1.97.1`（CI 使用此版本，含 `cargo`、`rustfmt`、`clippy`）
- **Node.js** `22`（至少 `22.12`，含 `npm`）
- **Docker** 与 **Docker Compose**（用于启动本地 PostgreSQL 16）

### 本地运行

1. **克隆仓库并启动本地数据库**

   ```bash
   git clone https://github.com/BUPT-GMC-4399/games-hub.git
   cd games-hub
   docker compose up -d
   ```

2. **启动 Rust 后端**。在另一个终端从仓库根目录执行。后端默认监听 `http://127.0.0.1:8080`，自动执行数据库迁移，并在空库中写入《霓虹漂移》和《轨道节拍》。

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

3. **启动 Vite 前端开发服务**。在另一个终端从仓库根目录执行，启动后打开 [本地游戏广场](http://127.0.0.1:5173)。Vite 会将 API、联机 WebSocket 和游戏资源请求代理到后端。

   ```bash
   cd frontend
   npm ci
   npm run dev
   ```

### 预览文档站

在另一个终端从仓库根目录执行以下命令，然后打开 [本地文档站](http://127.0.0.1:5174/docs/)。

```bash
cd docs
npm ci
npm run dev
```

在 `docs/` 运行 `npm run build` 后，前端开发服务也可在 `http://127.0.0.1:5173/docs/` 提供静态文档。热更新代理与独立后端托管的配置见 [本地开发与部署](docs/reference/deployment.md)。

### 验证 AI-Slop 和 Game Jam

在独立测试库启动本地服务。将 `GAMES_HUB_TEST_URL` 指向本机服务地址，设置合成管理员账号的 `GAMES_HUB_TEST_ADMIN` 与 `GAMES_HUB_TEST_PASSWORD`，在 `frontend/` 运行 `npm run test:community`。无头浏览器会创建一个测试用户，检查草稿、发布、报名、上传、投稿、更换与撤回，最后清理本次活动和作品。测试用户会留在测试库中。

### 验证多平台作品页

启动使用独立测试数据库和数据目录的本地服务，在 `frontend/` 下将 `GAMES_HUB_TEST_URL` 指向 `http://127.0.0.1:端口`，运行 `npm run test:showcase`。需要 Chromium 浏览器和支持 libx264 的 FFmpeg，可用 `PLAYWRIGHT_CHANNEL` 和 `FFMPEG_BIN` 指定。测试会创建临时账号和作品，用合成数据验证下载、播放、撤回和替换，不会安装程序。

服务会在内存中缓存站点入口。重新构建并替换前端文件后，请重启本地服务再验证。

### 环境变量

| 变量 | 默认值 | 说明 |
| :--- | :--- | :--- |
| `DATABASE_URL` | *必填* | PostgreSQL 数据库连接字符串 |
| `HOST` | `0.0.0.0` | HTTP 监听地址，本机预览建议设为 `127.0.0.1` |
| `PORT` | `8080` | HTTP 服务监听端口 |
| `DATA_DIR` | `./data` | 游戏包（`games/`）、封面（`covers/`）、APK 和宣传素材（`showcase/`）存储目录，备份时应与数据库一起保存 |
| `FRONTEND_DIR` | `../frontend/dist` | 前端构建产物目录 |
| `DOCS_DIR` | `<FRONTEND_DIR>/docs` | 可选覆盖纯静态文档产物目录（生产默认位于 `/dist/docs`） |
| `COOKIE_SECURE` | `false` | 是否为会话 Cookie 启用 `Secure` 属性（生产 HTTPS 下为 `true`） |
| `MCP_ALLOWED_HOST` | *未设置* | 额外允许接入 `/mcp` 的主机名，例如 `games.example.com`。本地回环地址始终允许，生产 Compose 使用 `APP_DOMAIN`。 |
| `GITHUB_GAMES_ORG` | `BUPT-GMC-4399` | 存放作者私有作品仓库的 GitHub 组织 |
| `GITHUB_GAMES_TOKEN` | *未设置* | 后端专用，需仓库 `Administration` 和 `Contents` 读写权限、组织 `Members` 只读权限。留空关闭 GitHub 同步，站内发布照常可用。[权限与配置](docs/reference/deployment.md#自动创建作品仓库) |
| `ADMIN_USERNAMES` | *未设置* | 逗号分隔的用户名列表，启动时为已存在的对应账号授予管理员权限 |
| `RUST_LOG` | `info` | `tracing` 日志输出级别 |

## 安全与沙盒边界

试玩 iframe 禁用 `allow-same-origin`，站点会话 Cookie 使用 `HttpOnly; SameSite=Lax; Path=/api`。ZIP 解包拒绝路径穿越和符号链接，并限制解压体积与文件数量。[沙盒与安全指南](docs/guide/sandbox-and-security.md) · [HTTP API 速查](docs/reference/api.md)

## 游戏联机

把 [双人井字棋](examples/multiplayer-tic-tac-toe.html) 作为单 HTML 作品上传并发布。双方登录 Games Hub 后打开同一个作品，一人建房并分享房间码，另一人输码加入。游戏代码负责回合、落子和胜负，Games Hub 负责管理房间和转发消息。

双方在试玩画面下方点击「加入语音」即可收听，点击「开麦」才会申请麦克风权限。线上需要 HTTPS，反向代理需保留原始 Host 并支持 `/multiplayer/voice` 的 WebSocket 升级。已有平台房间自动支持语音，创作者可以按需接入[按键说话和距离衰减](docs/multiplayer/index.md#房间语音)。

接入自己的游戏时，从试玩页获取一次性票据，再连接 WebSocket 操作房间。游戏可以查询本作品公开且未满员的房间，并在建房时附带自定义元数据。房主离开后，房主身份自动移交给下一位成员。[联机协议与客户端示例](docs/multiplayer/index.md)

## MCP 接入

使用 **Streamable HTTP** 连接 `https://games.luty.tech/mcp`，本地开发直连 `http://127.0.0.1:8080/mcp`。`search_games` 和 `get_game` 可匿名使用。

在「个人配置」生成可撤销的 MCP 令牌，并在客户端设置 `Authorization: Bearer <令牌>`，即可查询草稿、上传或编辑自己的作品。MCP 工具接受最大 16 MiB 的 HTML 或 ZIP 原文件。更大的作品可使用网页上传，或凭同一令牌调用 HTTP Multipart 接口。[客户端配置、工具参数与大文件示例](docs/mcp/index.md)

## 团队共建

- **游戏目录**。仓库提供 `catalog/registry.json`、子仓库 `games-hub.json` 规范和打包发布模板。团队可用 Git Submodule 锁定游戏源码版本，在子仓库生成 Release 附件。主站目录的自动同步仍在路线图上。[游戏目录接入指南](docs/guide/catalog-and-submodule.md) · [路线图](docs/roadmap/index.md)
- **独立游戏后端**。`deploy/templates/` 提供同机 Docker 容器和跨机服务的 Traefik 转发模板，可按游戏子域名配置 HTTPS 和 WebSocket。[游戏后端接入指南](docs/guide/game-backend-routing.md)

## 发布与部署

维护者基于最新 `origin/main` 提交推送 `vx.x.x` 标签。[发布流水线](.github/workflows/release-deploy.yml)校验标签，将后端、前端和 VitePress 文档一起打包，创建 GitHub Release，再通过 `production` 环境部署。流水线在服务器本机和公网核对 `/api/health` 返回的标签与提交号，同时检查 `/docs/`。生产容器由同一个后端进程托管主站和文档。

打标与版本递增见 [版本规范](.agents/rules/release-versioning.md)。回滚时在 GitHub Actions 手动运行发布工作流，并选择历史 `v*` 标签作为运行 ref。
