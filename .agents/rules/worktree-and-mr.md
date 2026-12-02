# Worktree 开发与 MR 提交流程规范

本仓库采用 **独立 Git Worktree 开发 + PR/MR 合入 `main`** 的协作流程，避免多个需求在主工作区相互污染。

## 1. 新需求自动创建工作树

- 承接新需求、功能迭代或缺陷修复时，**禁止直接在 `main` 分支修改代码**。
- 创建工作树前**必须先执行 `git fetch origin main` 同步远端**，并严格**基于远端 `origin/main` 最新提交**创建新分支与对应工作树，**禁止基于可能过期的本地 `main` 分支创建**。
- 所有工作树统一放在仓库根目录的 `.worktrees/` 下（已被 `.gitignore` 忽略）。

## 2. 命名规范

- 工作树目录名须**精炼概括当前需求核心**，使用简短英文 `kebab-case`（建议 2–4 个词，避免 `test1`、`temp`、`update` 等无意义名称）。
- 分支名使用 `<type>/<worktree-name>`（如 `feat/`、`fix/`、`refactor/`、`docs/`）：
  - 示例：游戏合集功能 → 分支 `feat/game-collections`，目录 `.worktrees/game-collections/`
  - 示例：修复 ZIP 编码 → 分支 `fix/zip-filename-utf8`，目录 `.worktrees/zip-filename-utf8/`

## 3. 工作树目录结构与 `targets/` 编译产物

每个新建工作树在 `.worktrees/<worktree-name>/` 下包含独立的 `frontend/`、`backend/` 源码目录，并建立专属 `targets/` 容纳前后端编译产物：

```text
.worktrees/
└── <worktree-name>/
    ├── backend/             # git worktree 检出的后端源码
    ├── frontend/            # git worktree 检出的前端源码
    └── targets/             # 本工作树独立编译产物（已 gitignore）
        ├── backend/         # Cargo 编译输出（CARGO_TARGET_DIR）
        └── frontend/        # Vite 构建输出（--outDir）
```

创建与构建命令示例（在仓库根目录执行，PowerShell）：

```powershell
# 1. 先同步远端，再基于远端 origin/main 最新提交创建工作树与分支
git fetch origin main
git worktree add -b feat/<worktree-name> .worktrees/<worktree-name> origin/main

# 2. 创建本工作树的 targets 产物目录
New-Item -ItemType Directory -Force `
  .worktrees/<worktree-name>/targets/backend, `
  .worktrees/<worktree-name>/targets/frontend | Out-Null

# 3. 后端验证（将 Cargo 产物输出到 targets/backend）
$env:CARGO_TARGET_DIR = (Resolve-Path ".worktrees/<worktree-name>/targets/backend").Path
Push-Location .worktrees/<worktree-name>/backend
cargo fmt --check
cargo test --locked
cargo clippy --all-targets -- -D warnings
Pop-Location

# 4. 前端验证（将 Vite 产物输出到 targets/frontend）
Push-Location .worktrees/<worktree-name>/frontend
npm ci --no-audit --no-fund
npx tsc --noEmit
npx vite build --outDir ../targets/frontend --emptyOutDir
Pop-Location
```

## 4. 提交与 MR（Pull Request）推送规范

- **禁止直接向 `main` 推送提交**；所有需求实现必须经由 MR / PR 合并进 `main`。
- **PR / MR 标题须使用“常规 Git 提交前缀 + 中文说明”**：格式为 `<type>(<scope>): <中文简明说明>` 或 `<type>: <中文简明说明>`，前缀遵循常规约定式提交（如 `feat`、`fix`、`docs`、`refactor`、`chore` 等），描述正文使用简洁明确的中文：
  - 示例：`feat(auth): 新增 GitHub OAuth 快捷登录`
  - 示例：`docs(agents): 补充发版版本与工作树提交流程规范`
- **推送前必须先在本地执行 Rebase**：当用户提出“推送”、“push”、“提上去”、“提交到远端 / 网上”、“创建 PR / MR”等代表向远端提交的行为时，在执行 `git push` 之前，**必须先执行 `git fetch origin main` 并在当前工作树分支执行一次本地 `git rebase origin/main`**，确保提交基于远端最新 `origin/main` 线性演进。
  - 若 rebase 出现冲突，先解决冲突并重新运行受影响模块的本地验证，确认无误后再推送。
  - 首次推送使用 `git push -u origin <branch>`；若分支此前已推送过远端，rebase 后使用 `git push --force-with-lease`（禁止裸 `--force`）。
- 在工作树内完成验证后，检查 `git status` 确认不包含 `targets/`、`.env` 或临时产物，再提交、本地 rebase、推送需求分支并创建 MR：

```powershell
Push-Location .worktrees/<worktree-name>
git status --short
git add <files>
git commit -m "<type>(<scope>): <中文简明说明>"

# 推送前先同步远端 main 并在本地执行一次 rebase
git fetch origin main
git rebase origin/main

# 首次推送用 -u；若远端已有该分支且因 rebase 改写历史，改用 --force-with-lease
git push -u origin feat/<worktree-name>
gh pr create --base main --head feat/<worktree-name> --title "<type>(<scope>): <中文简明说明>" --body "<变更说明>"
Pop-Location
```

- **自动派发场景**：当用户明确发出「自动派发」特殊指令时，除遵循上述提交、本地 `rebase` 与 PR 标题规范外，还须按 [auto-dispatch.md](auto-dispatch.md) 自动完成 PR 推送、等待检查与可合并判断、自动合并，以及无法合并时的 `rebase` 解冲突与重试闭环。
- MR 合入 `main` 后，及时清理对应工作树与已合并分支：

```powershell
git worktree remove .worktrees/<worktree-name>
git branch -d feat/<worktree-name>
```
