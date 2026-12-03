# 特殊指令：自动派发（Auto Dispatch）

当用户任务中明确包含特殊指令 **「自动派发」**（例如 `自动派发：<任务描述>` 或在需求末尾注明“自动派发”）时，表示用户授权 Agent 在完成任务实现与本地验证后，**全自动完成提交、推送分支、创建 PR、等待可合并条件、冲突 rebase 解决与自动合并到 `main`** 的闭环流程。

## 1. 触发条件与安全边界

- **触发条件**：仅当用户输入中明确出现「自动派发」指令时生效；未触发时严格维持默认红线（未经用户明确要求，禁止执行 `git push` 或合并 PR）。
- **授权范围**：`自动派发` 仅授权推送当前需求分支、创建/更新 PR、在出现冲突或分支落后时执行本地 `rebase` 并 `--force-with-lease` 推送、以及在 PR 满足可合并条件时自动合入 `main`。
- **仍须严格遵守的红线**：
  - **禁止直接向 `main` 推送提交**，所有变更必须经由独立工作树与 PR 合入 `main`。
  - **禁止跳过本地验证或绕过 CI / 分支保护强行合并**（禁止使用 `--admin` 等强制绕过参数）。
  - **禁止擅自打 `v*` 发版 Tag 或部署远端服务器**（发版仍须用户另行明确指令并遵循 [release-versioning.md](release-versioning.md)）。

## 2. 端到端执行流程

### 第 1 步：独立工作树开发与本地验证

1. 严格按照 [worktree-and-mr.md](worktree-and-mr.md) 先执行 `git fetch origin main`，基于远端 `origin/main` 最新提交在 `.worktrees/<worktree-name>/` 创建独立工作树与需求分支。
2. 完成任务实现，并运行改动范围对应的全部本地验证命令（后端 `cargo fmt --check`、`cargo test --locked`、`cargo clippy --all-targets -- -D warnings`；前端 `npm run build` / `npx tsc --noEmit` 等），确保全部通过。
3. 检查 `git status`，确认不包含 `targets/`、`.env` 或任何临时/无关产物。

### 第 2 步：提交、Rebase 并自动推送 PR

1. 在工作树分支提交变更，提交信息与 PR 标题均遵循“常规 Git 提交前缀 + 中文说明”。
2. 推送前必须先同步远端并本地 rebase：
   - 执行 `git fetch origin main` 与 `git rebase origin/main`。
   - 若 rebase 产生冲突，先解决冲突并重新运行受影响模块的本地验证。
3. 推送分支并创建 PR（若当前分支已有开放 PR，则直接复用该 PR）：
   - 首次推送：`git push -u origin <branch>`
   - 已推送分支因 rebase 改写历史后：`git push --force-with-lease origin <branch>`（禁止裸 `--force`）
   - 创建 PR：`gh pr create --base main --head <branch> --title "<type>(<scope>): <中文简明说明>" --body "<变更与验证说明>"`

### 第 3 步：等待 PR 完成检查并判断可合并状态

1. 监听并等待 PR 的 CI 检查完成（如 `CI Gate` 及对应模块检查）：
   - 执行 `gh pr checks <pr> --watch`（若当前改动未触发必选检查，直接查看状态）。
   - 查询 PR 合并状态：`gh pr view <pr> --json state,mergeable,mergeStateStatus,statusCheckRollup`（若推送后 GitHub 仍在计算合并性导致 `mergeable == "UNKNOWN"`，稍等片刻后重新查询）。
2. 若 CI 检查失败：
   - 拉取失败日志定位原因，在工作树内修复并重新跑通本地验证；
   - 提交修复、本地 `rebase origin/main`、`git push --force-with-lease` 推送更新，再回到本步骤等待 CI。

### 第 4 步：满足条件时自动合并

- 当 PR 的所有必需检查通过且可合并状态正常（`mergeable == "MERGEABLE"` 且 `mergeStateStatus` 为 `CLEAN` / `HAS_HOOKS` 等无阻塞可合入状态）时，自动执行合并：

```powershell
gh pr merge <pr> --merge --delete-branch
```

### 第 5 步：无法合并时的 Rebase 冲突处理与重试闭环

当 PR 处于无法合并状态（例如 `mergeable == "CONFLICTING"`、`mergeStateStatus` 为 `DIRTY` / `BEHIND`，或执行 `gh pr merge` 时因与最新 `main` 冲突/分支过期而失败）时，**自动进入冲突处理与重试闭环**：

1. 在对应工作树内同步最新远端并执行 rebase：
   ```powershell
   git fetch origin main
   git rebase origin/main
   ```
2. 逐项排查并解决所有冲突：
   - 同时保留上游 `origin/main` 的新改动与当前任务的功能意图，禁止盲目丢弃他人提交。
   - 解决完成后执行 `git add <resolved-files>` 与 `git rebase --continue`（必要时重复直至 rebase 完成）。
3. **重新运行受影响模块的本地验证命令**，确认冲突解决后格式、编译、静态检查与测试全部通过。
4. 使用安全强推更新 PR 分支：
   ```powershell
   git push --force-with-lease origin <branch>
   ```
5. 回到第 3 步重新等待 CI 检查通过与可合并状态确认，随后再次尝试执行 `gh pr merge <pr> --merge --delete-branch`。

> **重试上限与阻塞退出**：
> - 冲突 rebase → 推送 → 合并重试默认最多连续执行 **3 轮**。
> - 若超过重试上限，或遇到无法自动解除的硬性阻塞（如缺少仓库合并权限、分支保护要求人工 Review 审批、语义冲突无法安全裁决、或 CI 基础设施异常），立即停止重试，保持本地与 PR 现场整洁，向用户汇报 PR 链接、当前状态与具体阻塞原因。

### 第 6 步：合并后清理与结果回报

1. 确认 PR 状态已变为 `MERGED` 后，清理本地对应工作树与已合并分支：
   ```powershell
   git fetch origin main
   git worktree remove .worktrees/<worktree-name>
   git branch -d <branch>
   ```
2. 向用户交付清晰的结果汇报，包含：
   - PR 链接与最终合并状态 / 合并提交 SHA；
   - 实际执行的本地验证命令与 CI 检查结果；
   - 如过程中触发过 rebase 冲突解决或 CI 修复重试，简要说明冲突点与处理结果。

## 3. 标准命令参考（PowerShell）

```powershell
Push-Location .worktrees/<worktree-name>

# 1. 提交并 rebase 最新 origin/main
git status --short
git add <files>
git commit -m "<type>(<scope>): <中文简明说明>"
git fetch origin main
git rebase origin/main

# 2. 推送并创建 PR（若分支已存在远端历史则改用 --force-with-lease）
git push -u origin <branch>
$prUrl = gh pr create --base main --head <branch> --title "<type>(<scope>): <中文简明说明>" --body "<变更与验证说明>"

# 3. 等待 CI 并检查可合并状态
gh pr checks $prUrl --watch
gh pr view $prUrl --json state,mergeable,mergeStateStatus

# 4. 可合并时自动合入 main；若冲突/过期则 rebase 解冲突、重跑验证、--force-with-lease 推送后重试
gh pr merge $prUrl --merge --delete-branch

Pop-Location

# 5. 合入后清理工作树与本地分支
git fetch origin main
git worktree remove .worktrees/<worktree-name>
git branch -d <branch>
```
