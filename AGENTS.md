# Games Hub 工程约定

本仓库是 Web 端游戏作品共建集成站（Rust · Poem · PostgreSQL · React · TypeScript · Vite）。

## 工程入口

- [README](README.md)：项目介绍、本地开发启动与 Tag 发布说明。
- `backend/`：Rust + Poem 3 API、PostgreSQL 迁移（`migrations/`）与单元测试（`src/`）。
- `frontend/`：React 19 + TypeScript + Vite + Tailwind CSS v4 前端。
- `deploy/`：生产 `FROM scratch` 镜像、Docker Compose 与远程部署脚本；`.github/workflows/release-deploy.yml` 为 `v*` Tag 发布流水线。
- [.agents/](.agents/README.md)：项目规则位于 `.agents/rules/`，发布 Skill 通过 `.agents/skills` 子模块获取。
  - [worktree-and-mr.md](.agents/rules/worktree-and-mr.md)：**新需求开发与提交流程**（基于远端 `origin/main` 最新自动在 `.worktrees/<name>/` 创建精炼命名的独立工作树、隔离 `targets/frontend` 与 `targets/backend` 编译产物、推送前先本地 `rebase origin/main`，并以“常规提交前缀 + 中文说明”创建 MR/PR 合入 `main`）。
  - [auto-dispatch.md](.agents/rules/auto-dispatch.md)：**特殊指令「自动派发」规范**（触发后在任务完成并通过本地验证时自动推送 PR，等待检查通过并在可合并时自动合并；若无法合并则自动 `rebase origin/main` 处理冲突、重跑验证、重新推送并重试合并）。
  - [release-versioning.md](.agents/rules/release-versioning.md)：**发版 Tag 与版本递增规范**。正式版和 Nightly 都以生产站 `/api/health` 的实际部署版本与提交为准。GitHub Latest 和最高标签可能包含未上线的版本。

## 特殊指令

- **自动派发**：当用户指令中明确包含「自动派发」时，严格遵循 [auto-dispatch.md](.agents/rules/auto-dispatch.md)——在独立工作树完成任务与本地验证后，自动推送分支并创建 PR，在 PR 完成检查且满足可合并条件时自动合入 `main`；若无法合并（如冲突或分支落后），须自动执行 `git fetch origin main` 与 `git rebase origin/main` 处理冲突、重跑受影响模块本地验证、使用 `--force-with-lease` 重新推送并再次尝试合并。该指令仍禁止直推 `main`、绕过 CI/分支保护、打 `v*` Tag 或部署远端服务器。

## 修改边界与安全红线

- 新需求与功能迭代必须按 [worktree-and-mr.md](.agents/rules/worktree-and-mr.md) 基于远端 `origin/main` 最新自动创建独立工作树实现，禁止直接在 `main` 开发与直推 `main`；收到推送/提交远端指令时先在本地 `rebase origin/main`，创建 PR/MR 标题须采用“常规 Git 提交前缀 + 中文说明”。
- 修改前先检查工作区已有改动，保留与当前任务无关的修改。
- 修改 HTTP 接口、请求/响应结构或上传限制时，同步更新 `frontend/src/api.ts` 与相关页面调用方。
- 保持沙盒与上传安全边界，不得放宽：
  - 游戏试玩 `<iframe>` 禁止添加 `allow-same-origin`（避免第三方游戏读取主站登录态）。
  - ZIP 解包必须保留路径穿越（Zip Slip）、符号链接、文件数量与解压体积上限校验。
  - 会话 Cookie 必须保持 `HttpOnly` 与 `/api` 路径隔离。
- 测试与示例只使用合成数据；不得提交 `.env`、私钥、数据库导出或本地 `data/` 上传产物。
- 除明确触发「自动派发」特殊指令（按 [auto-dispatch.md](.agents/rules/auto-dispatch.md) 自动推送并合并 PR）外，未经用户明确要求，不要执行 `git push`、合并 PR、打 `v*` tag 或部署远端服务器。
- 正式发版按 [release-versioning.md](.agents/rules/release-versioning.md) 核对线上版本，去掉可能的 `_nightly` 后缀，**默认只递增最后一位 patch**，包括新功能和数据库迁移。只有用户明确指定时才升级中间位或首位。例如线上为 `v0.7.1`，即使保留了未部署的 `v0.8.0`，下一版仍为 `v0.7.2`。跳过已占用的末位，保留历史标签。无法确认线上版本时停止发版。

## 全站页面布局

- 所有页面按实际内容组织信息，避免左右栏失衡、大片空洞及下一节被长侧栏推远。高度差明显的内容优先采用纵向分区、横向步骤条或独立内容流，不靠固定高度、占位卡片或拉伸空白补齐。
- 文件上传合并选择、拖放和预览。空态避免并排放置空预览框与原生文件选择条，选中后就地展示文件名或预览，并提供更换和移除操作。
- 在桌面和手机宽度核对空数据、长文本、可选项展开、上传预览及不同权限和阶段。操作应贴近对应内容，首屏能看出当前状态和下一步，不得出现横向溢出。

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
