# 参与贡献 Games Hub

感谢你花时间参与贡献！🎮 本文档说明在本仓库开发、校验并提交合并请求（Pull Request）所需遵循的流程。

## 报告问题

- **缺陷反馈与功能建议**：请前往 [GitHub 问题跟踪页面](https://github.com/BUPT-GMC-4399/games-hub/issues/new) 提交。

> [!IMPORTANT]
> 请勿在公开问题单中披露安全漏洞；如发现安全隐患，请私下联系仓库维护者处理。

## 开发环境准备

前置环境要求：

- **Rust `1.97.1`**（包管理器：`cargo`，锁文件见 [`backend/Cargo.lock`](backend/Cargo.lock)）
- **Node.js `22`**（包管理器：`npm`，锁文件见 [`frontend/package-lock.json`](frontend/package-lock.json)）
- **PostgreSQL `16`**（可通过根目录 [`docker-compose.yml`](docker-compose.yml) 启动）

克隆仓库并初始化依赖：

```bash
git clone https://github.com/BUPT-GMC-4399/games-hub.git
cd games-hub
docker compose up -d
cd frontend && npm ci --no-audit --no-fund
```

本地启动后端前需配置 `DATABASE_URL`（示例配置见 [`docker-compose.yml`](docker-compose.yml)），切勿提交真实 `.env` 或密钥文件。

## 运行检查套件

按改动范围在对应目录下运行以下检查命令：

| 目录 | 命令 | 用途 |
| :--- | :--- | :--- |
| `backend/` | `cargo fmt --all -- --check` | 检查 Rust 代码格式 |
| `backend/` | `cargo clippy --all-targets --locked -- -D warnings` | 执行严格 Clippy 静态检查 |
| `backend/` | `cargo test --locked` | 运行后端单元测试 |
| `frontend/` | `npm ci --no-audit --no-fund` | 按锁文件安装前端依赖 |
| `frontend/` | `npm run build` | 执行 TypeScript 类型检查并构建前端 |
| `frontend/` | `npm run check` | 仅执行 TypeScript 类型检查 |
| 仓库根目录 | `bash -n deploy/server-deploy.sh` | 校验部署脚本语法 |
| 仓库根目录 | `docker compose -f deploy/compose.server.yaml config --quiet` | 校验生产编排配置（需提供占位环境变量） |
| 仓库根目录 | `docker compose -f docker-compose.yml config --quiet` | 校验本地编排配置 |

每次提交合并请求都会触发 [`.github/workflows/ci.yml`](.github/workflows/ci.yml)，按变更路径自动执行对应的后端、前端与部署配置检查，全部通过后 `CI Gate` 门禁才会放行。

## 分支与合并请求流程

1. **禁止直接向 `main` 推送提交。** 所有改动均应基于最新 `main` 拉出独立分支，通过合并请求（PR）合入 `main`。
2. **使用独立工作树开发。** 新需求与缺陷修复请遵循 [工作树与合并请求规范](.agents/rules/worktree-and-mr.md)，在 `.worktrees/<name>/` 下隔离源码与构建产物，并在合并后及时清理工作树与分支。
3. **遵循约定式提交格式。** 提交信息采用 `<type>(<scope>): <简明说明>` 或 `<type>: <简明说明>`（当前仓库未安装本地提交校验钩子，请手动遵循）。示例：
   - `feat: 新增游戏合集筛选功能`
   - `fix(backend): 改为流式限制 multipart 上传体积`
   - `chore(deploy): 切换 CI/CD 至受限部署封装脚本`
   - 破坏性变更：`feat(backend)!: 调整游戏上传接口响应结构`
4. **每次合并请求聚焦单一关注点。** 保持改动范围清晰；若修改后端 HTTP 接口或上传限制，请同步更新前端调用方，并严格遵守 [`AGENTS.md`](AGENTS.md) 中的沙盒与上传安全边界。

### 权限与审批

- 非 Org Owner 的新成员需要 maintainer 将其加入 `developers` team，才能在本仓库创建分支并推送。
- `main` Ruleset 要求通过 PR 且 `CI Gate` 必须通过；当前未强制人工 approve，CI 通过后作者可以自行合并。
- `main` 禁止 force push 与删除；`v*` 标签仅 `maintainers` team 可创建、更新和删除。

## 代码风格与质量门禁

本仓库未配置本地 Git 提交钩子；格式与静态检查由 [`.github/workflows/ci.yml`](.github/workflows/ci.yml) 在合并请求阶段统一执行：

- **Rust（`backend/`）** → `rustfmt` 格式检查与 `clippy` 静态检查（警告视为错误）
- **TypeScript / React（`frontend/`）** → `tsc --noEmit` 类型检查（随 `npm run build` / `npm run check` 执行）
- **部署配置（`deploy/`、`docker-compose.yml`）** → `bash -n` 语法检查与 `docker compose config` 配置校验

> [!TIP]
> 提交合并请求前在 `backend/` 下运行 `cargo fmt`，可避免因格式差异多等一轮持续集成检查。

## 发布流程

版本发布由 [`.github/workflows/release-deploy.yml`](.github/workflows/release-deploy.yml) 自动化完成：

1. 维护者在 `main` 分支已合入的提交上创建并推送 `v*` 标签；`v*` 标签仅 `maintainers` team 可创建、更新和删除。
2. 流水线校验标签位于 `origin/main` 历史中，执行后端测试与前端构建，编译静态二进制并创建 GitHub 发行版。
3. 部署 job 需等待 `production` environment 审批（`maintainers` team），审批通过后执行受限原子部署与健康检查。
4. 回滚时，在 Actions 手动运行 `Release & Deploy Games Hub`，选择历史 `v*` 标签作为运行 ref，并审批 `production` 环境。

普通贡献者只需提交合并请求并合入 `main`，无需手动打标签或执行发布。
