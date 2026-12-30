# 本地开发与部署

Games Hub 采用前后端与纯静态文档站一体化打包架构：生产环境下，前端 SPA 产物（`frontend/dist`）与纯静态文档产物（`docs/.vitepress/dist` → `dist/docs`）随 `x86_64-unknown-linux-musl` 静态 Rust 二进制一并打入 `FROM scratch` 极简容器镜像，由单个后端进程直接托管，无需额外维护独立 Nginx 或文档站服务器。

## 前置依赖

- **Rust `1.97.1`**（含 `cargo`、`rustfmt`、`clippy`）
- **Node.js `22`**（含 `npm`）
- **Docker** 与 **Docker Compose**（本地运行 PostgreSQL 16）

## 本地启动

### 1. 启动本地 PostgreSQL

```bash
docker compose up -d
```

### 2. 启动 Rust 后端（默认 `http://127.0.0.1:8080`）

首次启动会自动执行 `backend/migrations/` 下的 SQL 迁移，并在空库时写入内置示例游戏。

::: code-group

```bash [Linux / macOS]
cd backend
DATABASE_URL="postgres://games_hub:games_hub_dev_password@127.0.0.1:5432/games_hub" cargo run
```

```powershell [Windows PowerShell]
cd backend
$env:DATABASE_URL = "postgres://games_hub:games_hub_dev_password@127.0.0.1:5432/games_hub"
cargo run
```

:::

### 3. 启动前端开发服务（`http://127.0.0.1:5173`）

```bash
cd frontend
npm ci --no-audit --no-fund
npm run dev
```

Vite 开发服务已内置 `/api`、`/multiplayer/ws`、`/play-files`、`/covers` 反向代理。

### 4. 本地编写与预览纯静态文档（`docs/`）

```bash
cd docs
npm ci --no-audit --no-fund

# 热更新预览文档站（http://127.0.0.1:5174/docs/）
npm run dev

# 构建纯静态文档产物（输出到 docs/.vitepress/dist）
npm run build
```

::: tip 与主站联调 `/docs/`
- 运行 `cd docs && npm run build` 后，前端 Vite 开发服（`http://127.0.0.1:5173/docs/`）会自动直接托管刚构建好的 `docs/.vitepress/dist` 静态文件。
- 如果希望前端开发服直接代理到 VitePress 热更新服务器，可在启动 `frontend` 时设置环境变量 `DOCS_DEV_ORIGIN=http://127.0.0.1:5174`。
- 若只运行后端二进制，也可通过设置 `DOCS_DIR=../docs/.vitepress/dist` 直接在 `http://127.0.0.1:8080/docs/` 访问构建产物。
:::

## 环境变量说明

| 变量 | 默认值 | 说明 |
| :--- | :--- | :--- |
| `DATABASE_URL` | *必填* | PostgreSQL 连接字符串 |
| `HOST` | `0.0.0.0` | HTTP 监听地址。仅供本机预览时可设为 `127.0.0.1` |
| `PORT` | `8080` | HTTP 监听端口 |
| `DATA_DIR` | `./data` | 作品解压产物（`games/`）与封面（`covers/`）存储目录 |
| `FRONTEND_DIR` | `../frontend/dist` | 前端构建产物目录 |
| `DOCS_DIR` | `<FRONTEND_DIR>/docs` | 可选覆盖纯静态文档目录；生产环境直接位于 `/dist/docs` |
| `COOKIE_SECURE` | `false` | 是否为会话 Cookie 启用 `Secure`（HTTPS 生产环境为 `true`） |
| `MCP_ALLOWED_HOST` | *未设置* | 额外允许接入 `/mcp` 的主机名（生产 Compose 自动绑定为 `APP_DOMAIN`） |
| `ADMIN_USERNAMES` | *未设置* | 逗号分隔的初始管理员用户名列表，启动时自动提权 |
| `RUST_LOG` | `info` | `tracing` 日志级别 |

## 生产一体化部署架构

```text
release payload (games-hub-release-vX.Y.Z.tar.gz)
├── games-hub              # 静态编译 Rust 二进制 (x86_64-unknown-linux-musl)
└── dist/                  # 打入 FROM scratch 镜像的 /dist
    ├── index.html         # React SPA 入口
    ├── assets/            # 前端哈希静态资源
    └── docs/              # VitePress 纯静态文档产物（托管于 /docs/）
        ├── index.html
        ├── 404.html
        ├── assets/
        └── guide/ ...
```

### 发布流程（维护者）

生产发布由 `.github/workflows/release-deploy.yml` 自动驱动：

1. 所有代码改动须先通过 PR 且 `CI Gate`（包含后端、前端、纯静态文档与部署配置检查）合入 `main`。
2. 维护者在 `origin/main` 最新提交上创建语义化版本标签（格式 `vX.Y.Z`）并推送：

   ```bash
   git tag v0.2.0
   git push origin v0.2.0
   ```

3. 流水线依次验证标签位于 `origin/main` 历史中、运行后端测试与 `clippy`、构建前端与纯静态文档、编译 musl 静态二进制、将 `frontend/dist` 与 `docs/.vitepress/dist` 合并打包后发布 GitHub Release。
4. `production` 环境的 Runner 通过 Cloudflare Tunnel 连接 `DEPLOY_HOST`，并用 `DEPLOY_SSH_HOST_KEY` 校验服务器身份。上传发布包后，服务器构建 `FROM scratch` 镜像并更新应用容器。
5. 流水线在服务器和公网检查 `/docs/`，并核对 `/api/health` 返回的 Tag 和提交号。
6. **重新部署或回滚**可在 GitHub Actions 中选择包含当前部署配置的 `v*` 标签，再手动运行 `Release & Deploy Games Hub`。
