<a id="top"></a>

<img src="./frontend/src/assets/games-hub-icon.png" width="18%" align="left" alt="Games Hub 游戏手柄">

### Games Hub

上传 HTML 或 ZIP，分享试玩链接。

[在线试玩](https://games.luty.tech/) · [上传作品](https://games.luty.tech/manage/games/new) · [活动广场](https://games.luty.tech/events) · [文档中心](https://games.luty.tech/docs/)

[![CI](https://img.shields.io/github/actions/workflow/status/BUPT-GMC-4399/games-hub/ci.yml?branch=main&style=flat-square&label=CI)](https://github.com/BUPT-GMC-4399/games-hub/actions/workflows/ci.yml)
[![最新版本](https://img.shields.io/github/v/release/BUPT-GMC-4399/games-hub?style=flat-square&color=7c3aed)](https://github.com/BUPT-GMC-4399/games-hub/releases)
[![Rust](https://img.shields.io/badge/Rust-000000?style=flat-square&logo=rust)](backend/)
[![React](https://img.shields.io/badge/React-20232a?style=flat-square&logo=react)](frontend/)

<br clear="left"/>

<details>
<summary>目录</summary>

- [概览](#概览)
- [本地运行](#本地运行)
- [开发与部署](#开发与部署)

</details>

---

## 概览

- **[发布游戏](docs/guide/uploading-games.md)**　网页游戏在沙盒中运行，登录玩家还可以下载 Windows EXE 和 Android APK。
- **[AI-Slop 专区](https://games.luty.tech/ai-slop)**　用 AI 游戏原型快速验证创意。专区只收集建议，不接收 Bug 报告。
- **[Game Jam](docs/guide/events.md)**　在活动广场报名，创作期内可提交、更换或撤回参赛作品。
- **[从公开仓库拉取游戏](docs/guide/uploading-games.md#从组织公开仓库同步-html)**　选择单个 HTML 或静态游戏子目录，支持手动拉取、推送通知、定时复查和七天回滚。
- **[GitHub 同步](docs/guide/uploading-games.md#自动发布-github-release)**　站点先保存作品。绑定 GitHub 后，公开发布的游戏包可自动同步到组织私有仓库。

## 本地运行

准备 Rust 1.97.1、Node.js 22.12+ 和 Docker Compose。在仓库根目录打开两个终端。

**终端一**　启动 PostgreSQL 16 和后端。后端会自动执行数据库迁移，并在空库中添加两款示例游戏。

```bash
docker compose up -d db
cd backend
DATABASE_URL="postgres://games_hub:games_hub_dev_password@127.0.0.1:5432/games_hub" cargo run --locked
```

<details>
<summary>Windows PowerShell 命令</summary>

```powershell
docker compose up -d db
cd backend
$env:DATABASE_URL = "postgres://games_hub:games_hub_dev_password@127.0.0.1:5432/games_hub"
cargo run --locked
```

</details>

**终端二**　启动前端，打开[本地游戏广场](http://127.0.0.1:5173/)。

```bash
cd frontend
npm ci
npm run dev
```

## 开发与部署

- **游戏开发**　[双人井字棋示例](examples/multiplayer-tic-tac-toe.html) · [联机与语音](docs/multiplayer/index.md) · [玩家存档](docs/guide/player-data.md) · [MCP](docs/mcp/index.md) · [HTTP API](docs/reference/api.md)
- **参与共建**　[贡献指南](CONTRIBUTING.md) · [路线图](docs/roadmap/index.md) · [沙盒与安全](docs/guide/sandbox-and-security.md)
- **[上传容量](docs/reference/deployment.md#上传容量)**　将 [upload-limits.json](backend/upload-limits.json) 复制到 `DATA_DIR` 后调整，重启生效。HTML、ZIP 原文件、EXE 和封面默认不限大小。
- **[GitHub App 服务端配置](docs/reference/github-app.md)**　核对实际数据卷、安装密钥、验证 Webhook 和轮换凭据。
- **站点运维**　[环境变量与部署](docs/reference/deployment.md) · [版本规范](.agents/rules/release-versioning.md) · [推送 `vX.Y.Z` 标签触发发布](.github/workflows/release-deploy.yml)
