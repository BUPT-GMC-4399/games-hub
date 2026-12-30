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
| `GITHUB_GAMES_ORG` | `BUPT-GMC-4399` | 存放作者私有作品仓库的 GitHub 组织 |
| `GITHUB_GAMES_TOKEN` | *未设置* | 后端用于建仓、检查组织成员身份、管理维护权限和发布 Release 的细粒度个人访问令牌 |
| `ADMIN_USERNAMES` | *未设置* | 逗号分隔的初始管理员用户名列表，启动时自动提权 |
| `RUST_LOG` | `info` | `tracing` 日志级别 |

## 自动创建作品仓库

作者在 Games Hub 上传文件或更新版本。服务器以站内包体为准，将符合条件的版本发布到组织私有仓库。后续更新只需在站内替换作品包，作者无需手动打标签。

### 启用条件与令牌权限

留空令牌即可关闭私有仓库发布，站内上传、发布和回滚照常可用。启用后，后台会为已绑定 GitHub 且保存过作品的作者自动创建组织私有仓库，包括只有草稿或里空间作品的作者。只有表空间已发布作品的网页包、EXE 和 APK 会同步，已有作品也会补同步。请在启用前确认[同步范围与历史版本保留规则](/guide/uploading-games#自动发布-github-release)。

1. 核对[组织基础权限](https://docs.github.com/en/organizations/managing-user-access-to-your-organizations-repositories/managing-repository-roles/setting-base-permissions-for-an-organization)。`BUPT-GMC-4399` 当前为 `Read`，成员可读组织私有仓库。此设置影响组织的所有仓库。请勿向作品仓库添加外部协作者。
2. 使用有权在组织内创建私有仓库、管理协作者和发布 Release 的成员账号，[创建细粒度个人访问令牌](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens)（fine-grained PAT）。将资源所有者设为该组织，确保令牌覆盖新建仓库，并完成组织要求的审批。所需权限见下表。

| 令牌权限 | 访问级别 | 用途 |
| --- | --- | --- |
| 仓库 `Administration` | 读写 | [创建仓库](https://docs.github.com/en/rest/repos/repos#create-an-organization-repository)、[管理维护权限](https://docs.github.com/en/rest/collaborators/collaborators#add-a-repository-collaborator) |
| 仓库 `Contents` | 读写 | [创建与发布 Release](https://docs.github.com/en/rest/releases/releases#create-a-release)、[上传附件](https://docs.github.com/en/rest/releases/assets#upload-a-release-asset) |
| 组织 `Members` | 只读 | [核对组织成员身份](https://docs.github.com/en/rest/orgs/members#get-organization-membership-for-a-user) |

组织令牌只保存在服务端。请勿将它放进前端配置、作品包、源码仓库或公开日志。生产 Compose 仅向 `app` 注入令牌。仓库根目录的 `docker-compose.yml` 只启动开发数据库。

### 配置服务器

直接运行后端时，将 `GITHUB_GAMES_ORG` 和 `GITHUB_GAMES_TOKEN` 注入后端进程。使用生产 Compose 时，在服务器上通过 `docker ps --filter label=com.docker.compose.service=app` 确定生产容器，然后按下列命令定位部署配置。只查看 Compose 标签，避免把含令牌的容器环境打印到日志。

```bash
CID='替换为 Games Hub 应用容器 ID'
docker inspect -f '{{index .Config.Labels "com.docker.compose.project.working_dir"}}' "$CID"
docker inspect -f '{{index .Config.Labels "com.docker.compose.project.config_files"}}' "$CID"
```

进入生产服务器上 `compose.server.yaml` 所在目录，保留 `.env` 原有项目，修改或添加以下两项。在 `GITHUB_GAMES_TOKEN=` 后填写细粒度令牌。留空会关闭自动发布。

```dotenv
GITHUB_GAMES_ORG=BUPT-GMC-4399
GITHUB_GAMES_TOKEN=
```

```bash
chmod 600 .env
docker compose -f compose.server.yaml --env-file .env up -d --no-deps --force-recreate app
# 等待服务就绪后核对版本
curl -fsS http://127.0.0.1:48300/api/health
```

### 验收

确认健康检查返回预期版本。用已绑定 GitHub 的测试作者上传一份合成 HTML 并发布到表空间，在「我的看板」查看发布状态。若有组织访问权限，可在作者私有仓库中检查 Release 的 `game.zip`。替换包体应发布新版本，只修改介绍不应重复发布。草稿和里空间作品不发布。

### 权限与排查

- 仅目标组织的活跃成员可获得本人仓库的维护权限（`maintain`）。等待邀请确认不影响自动发布，过期邀请由后台处理。组织外作者可以查看[同步状态](/reference/api#github-作品仓库与自动发布)，不会收到邀请、仓库名或 Release 链接。
- 解绑或离开组织后，后台只回收由站点发放的维护权限。管理员主动撤销或降低维护权限后，后台报告冲突，请管理员核实后处理。
- 后台核对仓库归属和 GitHub 仓库 ID。仓库被删除后，后台会尝试按原名新建。若已有同名仓库，系统报告冲突，请管理员核实归属。系统不会接管同名仓库。
- 同步失败时，后台会自动重试。持续失败时，请检查组织名、令牌有效期、权限及组织审批状态。解绑时若无法回收授权，检查日志中的 `creator_repository_sync_failed`（`phase=revoking`）和仓库归属。旧授权回收成功后，才能向改绑的账号授予维护权限。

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
4. `production` 环境的 Runner 通过 SSH 直连 `DEPLOY_HOST`，并用 `DEPLOY_SSH_HOST_KEY` 校验服务器身份。上传发布包后，服务器构建 `FROM scratch` 镜像并更新应用容器。
5. 流水线在服务器和公网检查 `/docs/`，并核对 `/api/health` 返回的 Tag 和提交号。
6. **重新部署或回滚**可在 GitHub Actions 中选择包含当前部署配置的 `v*` 标签，再手动运行 `Release & Deploy Games Hub`。

## 上传容量

后端内置 `backend/upload-limits.json`。要在部署后调整，将该文件完整复制到 `DATA_DIR/upload-limits.json`。生产 Compose 默认挂载宿主机的 `./data/` 到容器的 `/data/`，本地开发默认目录为 `backend/data/`。修改后重启服务并刷新作品编辑页，无需重新构建。文件不存在时使用内置值。格式错误、缺项、多余字段、零值或溢出会阻止启动。HTML、ZIP 原文件、EXE 和封面使用 `null` 表示不设单文件上限。

```json
{
  "zip_mib": null,
  "unpacked_mib": 2048,
  "zip_files": 1000,
  "exe_mib": null,
  "html_mib": null,
  "cover_mib": null,
  "apk_mib": 80,
  "trailer_mib": 80,
  "screenshot_mib": 5,
  "mcp_file_mib": 16,
  "mcp_request_mib": 32,
  "gzip_html_mib": 120
}
```

- 所有非空的 `_mib` 值以 MiB 为单位，1 GiB 等于 1024 MiB。`zip_mib` 控制网页和 HTTP Multipart 的 ZIP 原文件。`exe_mib` 独立控制 EXE 主文件及附件。调整后不会删除旧作品。
- `unpacked_mib` 与 `zip_files` 限制 ZIP 的解压大小和文件数。`html_mib` 限制单个 HTML 文件。压缩传输 HTML 时，还会检查解压上限 `gzip_html_mib`，较大文件由前端直接上传原件。封面、APK、预告片和单张截图分别使用 `cover_mib`、`apk_mib`、`trailer_mib`、`screenshot_mib`。
- MCP JSON 内联文件受 `mcp_file_mib` 和对应类型限制，请求体上限 `mcp_request_mib` 还需容纳 Base64 和元数据。网页上传的 HTML 和封面分块写入临时文件。MCP JSON 会占用内存，大文件请用 HTTP Multipart。
- 通过 `GET /api/upload-limits` 核对生效值。代理需要允许整个表单（含附件和封装开销），并给慢速上传留足读取时间。例如 10 Mbit/s 上传 1 GiB 约需 15 分钟。Traefik 入口的读取超时由外部代理管理。
- 每个进程最多并行处理两份 ZIP。磁盘须容纳临时包、解压文件、当前版本和回滚版本。空间不足时检查数据卷，勿手工删除仍被引用的目录。
