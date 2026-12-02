# Games Hub 工程约定

本仓库是 Web 端游戏作品共建集成站（Rust · Poem · PostgreSQL · React · TypeScript · Vite）。

## 工程入口

- [README](README.md)：项目介绍、本地开发启动与 Tag 发布说明。
- `backend/`：Rust + Poem 3 API、PostgreSQL 迁移（`migrations/`）与单元测试（`src/`）。
- `frontend/`：React 19 + TypeScript + Vite + Tailwind CSS v4 前端。
- `deploy/`：生产 `FROM scratch` 镜像、Docker Compose 与远程部署脚本；`.github/workflows/release-deploy.yml` 为 `v*` Tag 发布流水线。
- `.agents/`：项目级 Agent 目录，存放可复用 Skill（`.agents/skills/<name>/SKILL.md`）与项目级提示词/规则（`.agents/rules/*.md`）。
  - [worktree-and-mr.md](.agents/rules/worktree-and-mr.md)：**新需求开发与提交流程**（自动在 `.worktrees/<name>/` 创建精炼命名的独立工作树、隔离 `targets/frontend` 与 `targets/backend` 编译产物，并统一走 MR/PR 合入 `main`）。

## 修改边界与安全红线

- 新需求与功能迭代必须按 [worktree-and-mr.md](.agents/rules/worktree-and-mr.md) 自动创建独立工作树实现，禁止直接在 `main` 开发与直推 `main`，完成后走 MR/PR 合并。
- 修改前先检查工作区已有改动，保留与当前任务无关的修改。
- 修改 HTTP 接口、请求/响应结构或上传限制时，同步更新 `frontend/src/api.ts` 与相关页面调用方。
- 保持沙盒与上传安全边界，不得放宽：
  - 游戏试玩 `<iframe>` 禁止添加 `allow-same-origin`（避免第三方游戏读取主站登录态）。
  - ZIP 解包必须保留路径穿越（Zip Slip）、符号链接、文件数量与解压体积上限校验。
  - 会话 Cookie 必须保持 `HttpOnly` 与 `/api` 路径隔离。
- 测试与示例只使用合成数据；不得提交 `.env`、私钥、数据库导出或本地 `data/` 上传产物。
- 未经用户明确要求，不要执行 `git push`、打 `v*` tag 或部署远端服务器。

## 验证命令

按改动范围运行以下真实命令，交付时说明实际执行的命令和结果（不以假定或桩结果代替验证）：

```powershell
# 后端（在 backend/ 下执行）
cargo fmt --check
cargo test --locked
cargo clippy --all-targets -- -D warnings

# 前端（在 frontend/ 下执行）
npm run build
```
