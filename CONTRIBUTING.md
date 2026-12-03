# 参与贡献 Games Hub

感谢你花时间参与贡献！🎮 本文档说明在本仓库开发、校验并提交合并请求（Pull Request）所需遵循的流程。

## 报告问题

- **缺陷反馈与功能建议**：请前往 [GitHub 问题跟踪页面](https://github.com/BUPT-GMC-4399/games-hub/issues/new) 提交。

> [!IMPORTANT]
> 请勿在公开问题单中披露安全漏洞；如发现安全隐患，请私下联系仓库维护者处理。

## 开发环境准备

前置环境要求：

- **Rust `1.97.1`**（CI 版本，含 `cargo`、`rustfmt`、`clippy`）。[后端锁文件](backend/Cargo.lock)
- **Node.js `22`**（至少 `22.12`，含 `npm`）。[前端锁文件](frontend/package-lock.json) · [文档站锁文件](docs/package-lock.json)
- **PostgreSQL `16`**（可通过 Docker Compose 启动）。[本地 Compose 配置](docker-compose.yml)

克隆仓库后，按[工作树与合并请求规范](.agents/rules/worktree-and-mr.md#1-新需求自动创建工作树)创建工作树。

```bash
git clone https://github.com/BUPT-GMC-4399/games-hub.git
cd games-hub
git fetch origin main
git worktree add -b docs/guide-refresh .worktrees/guide-refresh origin/main
cd .worktrees/guide-refresh
```

在工作树的 `frontend/` 或 `docs/` 目录用 `npm ci` 安装对应依赖。运行本地站点时，在工作树根目录启动 PostgreSQL，并为后端设置 `DATABASE_URL`。切勿提交真实 `.env` 或密钥文件。[本地启动步骤](README.md#本地运行)

参与多人改造前，可在[路线图与任务清单](docs/roadmap/index.md)查看待认领事项和现有进展。

## 接入共建游戏

在游戏仓库编写 `games-hub.json`，用发布模板从子仓库构建 `dist.zip`。使用 Git Submodule 接入时，在主仓库工作树添加子模块，更新 `catalog/registry.json`，校验两个清单并提交 PR。[游戏目录接入指南](docs/guide/catalog-and-submodule.md)

作品自带后端时，可根据部署位置选择同机容器或跨机服务的 Traefik 模板。[游戏后端接入指南](docs/guide/game-backend-routing.md)

## 运行检查套件

PR 必须通过 [`CI Gate`](.github/workflows/ci.yml)。CI 按改动路径运行后端、前端、VitePress 文档站和部署配置检查，手动运行 CI 或进入合并队列时会执行全部检查。提交前可按改动范围在对应目录运行同样的命令。

| 目录 | 命令 | 用途 |
| :--- | :--- | :--- |
| `backend/` | `cargo fmt --all -- --check` | 检查 Rust 代码格式 |
| `backend/` | `cargo clippy --all-targets --locked -- -D warnings` | 执行严格 Clippy 静态检查 |
| `backend/` | `cargo test --locked` | 运行后端单元测试 |
| `frontend/`、`docs/` | `npm ci --no-audit --no-fund` | 按各自的锁文件安装依赖 |
| `frontend/` | `npm run build` | 执行 TypeScript 类型检查并构建前端 |
| `frontend/` | `npm run check` | 仅执行 TypeScript 类型检查 |
| `docs/` | `npm run build` | 构建 VitePress 文档站 |
| 仓库根目录 | `bash -n deploy/server-deploy.sh` | 校验部署脚本语法 |
| 仓库根目录 | `docker compose -f deploy/compose.server.yaml config --quiet` | 校验生产编排配置（需提供占位环境变量） |
| 仓库根目录 | `docker compose -f docker-compose.yml config --quiet` | 校验本地编排配置 |

生产 Compose 校验所需的占位变量见 [CI 工作流](.github/workflows/ci.yml)。在独立工作树中，按[构建产物隔离约定](.agents/rules/worktree-and-mr.md#3-工作树目录结构与-targets-编译产物)将后端和前端的构建产物输出到 `targets/backend` 和 `targets/frontend`。

## 分支与合并请求流程

1. **通过 PR 合入 `main`。** 先执行 `git fetch origin main`，再基于最新 `origin/main` 创建独立分支。禁止直接向 `main` 推送提交。
2. **使用独立工作树开发。** 新需求与缺陷修复请遵循 [工作树与合并请求规范](.agents/rules/worktree-and-mr.md)，在 `.worktrees/<name>/` 下隔离源码与构建产物，并在合并后及时清理工作树与分支。
3. **使用约定式提交前缀和中文说明。** 提交信息与 PR 标题采用 `<type>(<scope>): <中文简明说明>` 或 `<type>: <中文简明说明>`。

   - `feat: 新增游戏合集筛选功能`
   - `fix(backend): 改为流式限制 multipart 上传体积`
   - `chore(deploy): 切换 CI/CD 至受限部署封装脚本`
   - `feat(backend)!: 调整游戏上传接口响应结构`（破坏性变更）

4. **每次合并请求聚焦单一关注点。** 保持改动范围清晰；若修改后端 HTTP 接口或上传限制，请同步更新前端调用方，并严格遵守 [`AGENTS.md`](AGENTS.md) 中的沙盒与上传安全边界。
5. **推送前同步远端并 rebase。** 执行 `git fetch origin main` 和 `git rebase origin/main`。遇到冲突时，解决后重跑受影响模块的检查。已推送的分支因 rebase 改写历史时，使用 `git push --force-with-lease`。

通过 Agent 执行自动提交、推送与合并时，使用[「自动派发」规范](.agents/rules/auto-dispatch.md)。

### 权限与审批

- 需要仓库写入权限的组织成员，可请维护者将其加入有 Write 权限的 `developers` 团队。
- 合入 `main` 须通过 `CI Gate` 并解决所有代码评审讨论。具有合并权限的作者可在满足仓库规则后合并自己的 PR。
- `main` 禁止 force push 与删除；`v*` 标签仅 `maintainers` team 可创建、更新和删除。

## 代码风格与质量门禁

本仓库未配置本地 Git 提交钩子；格式与静态检查由 [`.github/workflows/ci.yml`](.github/workflows/ci.yml) 在合并请求阶段统一执行：

- **Rust（`backend/`）** → `rustfmt` 格式检查与 `clippy` 静态检查（警告视为错误）
- **TypeScript / React（`frontend/`）** → `tsc --noEmit` 类型检查（随 `npm run build` / `npm run check` 执行）
- **VitePress（`docs/`）** → 静态文档构建
- **部署配置（`deploy/`、`docker-compose.yml`）** → `bash -n` 语法检查与 `docker compose config` 配置校验

> [!TIP]
> 提交合并请求前在 `backend/` 下运行 `cargo fmt`，可避免因格式差异多等一轮持续集成检查。

## 发布流程

维护者按[版本规范](.agents/rules/release-versioning.md)在最新 `origin/main` 提交上创建并推送 `vx.x.x` 标签。[发布流水线](.github/workflows/release-deploy.yml)负责验证、构建、创建 GitHub Release，并通过 `production` 环境部署。

普通贡献者只需提交合并请求并合入 `main`，无需手动打标签或执行发布。
