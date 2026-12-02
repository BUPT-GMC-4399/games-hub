# 发版 Tag 与版本递增规范

本仓库通过推送发版 Tag 触发 [`.github/workflows/release-deploy.yml`](../../.github/workflows/release-deploy.yml) 完成构建、GitHub Release 创建与生产部署。

## 1. 版本号格式要求

- 发版 Tag **必须**采用 `vx.x.x` 三段式格式（正则：`^v[0-9]+\.[0-9]+\.[0-9]+$`，即 `v<major>.<minor>.<patch>`）。
- 其中每一段 `x` 均为**任意长度的非负纯数字**（如 `v0.0.1`、`v0.1.12`、`v1.10.100`）。
- 禁止使用非三段式（如 `v1`、`v0.1`）或随意附加非数字后缀的 Tag 名。

## 2. 版本号递增约定

- 推荐从 `v0.0.1` 开始依次递增维护版本序列：
  - 常规修复或小步迭代优先递增末尾 `patch` 位（如 `v0.1.2` → `v0.1.3`）。
  - 较明显的新功能或阶段性里程碑可递增 `minor` 或 `major` 位，并将更低位归零（如 `v0.1.3` → `v0.2.0`）。
- 打新 Tag 前必须先同步远端标签并检查当前最高版本，在其基础上严格递增，禁止重复占用已有版本号或版本号倒退。

## 3. 发版前提与安全约束

- **未经用户明确要求，禁止擅自创建或推送任何发版 Tag。**
- 发版 Tag 必须指向已同步的远端 `origin/main` 最新提交（CI 会强制校验 Tag 位于 `origin/main` 历史中；`v*` 标签仅 `maintainers` team 可推送）。

## 4. 标准操作示例（PowerShell）

```powershell
# 1. 同步远端 main 与已有 tags
git fetch origin main --tags

# 2. 查看现有最高 vx.x.x 版本号，确定递增后的新版本
git tag -l 'v*' --sort=-v:refname | Select-Object -First 10

# 3. 基于远端 origin/main 最新提交打 Tag 并推送（仅在用户明确要求发版时执行）
git tag -a v0.1.3 origin/main -m "Release v0.1.3"
git push origin v0.1.3
```
