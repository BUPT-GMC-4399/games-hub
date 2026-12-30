# 发版 Tag 与版本递增规范

本仓库通过推送发版 Tag 触发 [`.github/workflows/release-deploy.yml`](../../.github/workflows/release-deploy.yml) 完成构建、GitHub Release 创建与生产部署。

## 1. 版本号格式要求

- 正式版 Tag **必须**采用 `vx.x.x` 三段式格式（正则：`^v[0-9]+\.[0-9]+\.[0-9]+$`，即 `v<major>.<minor>.<patch>`）。
- 其中每一段 `x` 均为**任意长度的非负纯数字**（如 `v0.0.1`、`v0.1.12`、`v1.10.100`）。
- GitHub Release 标题使用完整标签，例如 `v0.3.3` 或 `v0.3.3_nightly`。

## 2. 版本号递增约定

- 发版前读取生产站 `/api/health`，核对 `status`、`version` 和 `revision`。线上为 Nightly 时去掉一次 `_nightly` 后缀。GitHub 在部署前就会创建 Release，因此 Latest 和最高标签都可能领先于线上版本。
- 默认只将末位 `patch` 加一，包括新功能、里程碑和数据库迁移。只有用户明确要求时才递增 `minor` 或 `major`。例如线上为 `v0.7.1` 或 `v0.7.1_nightly`，GitHub 保留了未上线的 `v0.8.0`，下次正式版仍用 `v0.7.2`。
- 先同步远端 `main` 并查询远端标签。候选标签已占用时在同一 `major.minor` 下继续递增末位。禁止覆盖、移动或删除历史正式版标签。用户指定的版本已占用时先说明冲突。
- 健康检查失败、版本或提交无效、正式版标签与线上提交不符时停止发版。上线后再次核对 `version` 和 `revision` 与发布标签、提交一致。

## 3. 发版前提与安全约束

- **未经用户明确要求，禁止擅自创建或推送任何发版 Tag。**
- 发版 Tag 必须指向已同步的远端 `origin/main` 最新提交（CI 会强制校验 Tag 位于 `origin/main` 历史中；`v*` 标签仅 `maintainers` team 可推送）。

## 4. GitHub Actions Nightly

[`nightly-release.yml`](../../.github/workflows/nightly-release.yml) 每天北京时间 02:00 在 GitHub Actions 运行。它等待发版任务结束，然后读取生产站实际版本及提交。线上为 `v0.7.2` 或 `v0.7.2_nightly` 时，目标均为 `v0.7.2_nightly`。

仅当 `main` 相对线上 `revision` 有新增提交且文件有变化时才推送。推送前重新核对线上版本、提交与远端 `main`。已有 Nightly 标签用于防止并发覆盖。若标签已指向目标提交但线上仍是旧版，检查上次部署任务。Nightly 标为预发布。

维护者需在仓库的 Actions secrets 中配置 `NIGHTLY_TAG_TOKEN`。使用仅授权本仓库、具有 Contents 读写权限的 fine-grained PAT，持有者须具备 `release-tags` 规则允许的发版权限。该凭据推送标签时会触发现有的标签工作流。

## 5. 正式版操作示例（PowerShell）

```powershell
# 1. 只读核对生产版本与提交，同步主分支和正式版标签
git fetch --no-tags origin main
if ($LASTEXITCODE) { throw '同步 main 失败' }
$live = Invoke-RestMethod "https://games.luty.tech/api/health?check=$([guid]::NewGuid())" -TimeoutSec 10 -ErrorAction Stop
if ($live.status -cne 'ok' -or $live.revision -cnotmatch '^[0-9a-f]{40}$' -or
    $live.version -cnotmatch '^(v[0-9]+\.[0-9]+)\.([0-9]+)(_nightly)?$') { throw '无法确认线上版本' }
$prefix = $Matches[1]
$patch = [bigint]$Matches[2]
$stable = $live.version -creplace '_nightly$', ''
git fetch --no-tags origin "refs/tags/${stable}:refs/tags/$stable"
if ($LASTEXITCODE) { throw '获取线上正式版标签失败' }
$commit = git rev-parse --verify "refs/tags/${stable}^{commit}"
if ($LASTEXITCODE -or ($stable -ceq $live.version -and $commit -cne $live.revision)) { throw '线上标签与提交不符' }
git merge-base --is-ancestor $commit $live.revision
if ($LASTEXITCODE) { throw '线上版本与正式版历史不符' }
git merge-base --is-ancestor $live.revision origin/main
if ($LASTEXITCODE) { throw '线上提交不在 main 历史中' }

# 2. 仅递增末位，跳过已占用的标签
$tags = git ls-remote --refs --tags origin "refs/tags/$prefix.*"
if ($LASTEXITCODE) { throw '查询远端标签失败' }
$used = $tags | ForEach-Object { ($_ -split "\s+")[-1] }
do { $patch += 1; $next = "$prefix.$patch" } while ($used -ccontains "refs/tags/$next")
Write-Output "$($live.version) -> $next"

# 3. 仅在用户明确要求发版并核对目标版本后执行
git tag -a $next origin/main -m "Release $next"
if ($LASTEXITCODE) { throw '创建标签失败' }
git push origin "refs/tags/$next"
```
