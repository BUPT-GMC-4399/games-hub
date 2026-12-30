# 多游戏目录清单与 Submodule 接入指南

如果你只想把自己的游戏发布到 Games Hub，请查看[上传与自动发布 GitHub Release](/guide/uploading-games#自动发布-github-release)。组织为作者自动创建的作品仓库无需登记到 `catalog/`，也无需添加子模块。

本文介绍团队单独维护的游戏目录、发布模板和子模块接入流程。主站目录的[自动同步仍在规划中](/roadmap/)。

## 为什么采用源码索引与产物解耦架构

如果把所有游戏的源码和前端构建产物直接放进主仓库，会导致主仓库体积膨胀、CI 构建时间不可控，也会破坏主站 `FROM scratch` 运行镜像的轻量与安全边界。Games Hub 采用职责分离的多源分发模式：

1. **`.gitmodules` 与 `catalog/registry.json` 只做索引与版本锁**：
   - 主仓库通过 `catalog/games/<slug>` 挂载子仓库的 Git Submodule，仅记录源码地址与锁定版本，**不直接从主仓库构建或打包游戏产物**。
   - `catalog/registry.json` 集中登记所有 Git 来源游戏（`git_submodule` 与 `git_external`）的元索引、对应 `games-hub.json` 路径及同步策略。
   - **社区上传作品**以服务端数据库和 `DATA_DIR` 中的版本为准。后台向组织私有仓库发布 Release 附件，与团队目录清单相互独立。
2. **子仓库独立构建并发布 `dist.zip` 到 GitHub Release**：
   - 各游戏可使用任意技术栈（纯静态 HTML、Vite/React/TypeScript、Godot 4、Unity WebGL 等），在各自仓库通过标准工作流打包 `dist.zip` 并生成 `dist.zip.sha256` 校验文件。
3. **主站按需拉取、校验并原子落盘**：
   - 主站同步引擎根据 `artifact_url` 下载 `dist.zip`，校验 `sha256`、压缩包大小、解压总体积、文件数量及路径安全性（禁止 Zip Slip 与符号链接），随后解压落盘为不可变目录 `bundles/<bundle_id>`，实现**单游戏零停机热更新与秒级回滚**。

```text
游戏子仓库 (独立演进)                   Games Hub 主仓库 & 控制面
├─ games-hub.json (契约清单)  ──引用──>  .gitmodules + catalog/registry.json
└─ Tag v1.0.0 触发 CI                    │
   └─ 构建 -> 校验 -> dist.zip           │ (按需同步 / Webhook)
      └─ 发布 GitHub Release  ──拉取──>  校验 SHA-256 & 解压落盘 -> bundles/<bundle_id>
```

## 目录规范文件一览

| 文件路径 | 作用 |
| :--- | :--- |
| `catalog/registry.json` | 主站多游戏目录注册表，声明所有已接入的 Git 来源游戏索引 |
| `catalog/schemas/registry.schema.json` | `catalog/registry.json` 的 JSON Schema（Draft 2020-12） |
| `catalog/schemas/games-hub.schema.json` | 子仓库根目录 `games-hub.json` 的标准 JSON Schema |
| `catalog/templates/publish-game.yml` | 子仓库 GitHub Actions 自动构建、打包与发布 Release 模板 |

---

## 第一步：在子仓库根目录编写 `games-hub.json`

每个接入主目录的游戏子仓库，都需要在仓库根目录（或 `registry.json` 中 `manifest_path` 指定的相对路径）放置一份 `games-hub.json`。建议在文件顶部引用 `$schema`，以在编辑器中获得字段提示与实时校验。

### 示例配置

```json
{
  "$schema": "https://raw.githubusercontent.com/BUPT-GMC-4399/games-hub/main/catalog/schemas/games-hub.schema.json",
  "schema_version": "1.0",
  "slug": "neon-drift",
  "title": "霓虹漂移",
  "summary": "快节奏赛博街机躲避小游戏",
  "category": "arcade",
  "tags": ["arcade", "canvas", "cyberpunk"],
  "version": "1.0.0",
  "entry": "index.html",
  "source_type": "git_submodule",
  "repo_url": "https://github.com/BUPT-GMC-4399/game-neon-drift",
  "git_ref": "v1.0.0",
  "backend": {
    "mode": "none"
  }
}
```

### 核心字段说明

| 字段 | 必填 | 说明 |
| :--- | :---: | :--- |
| `slug` | 是 | 作品唯一 URL 标识，1–60 位小写字母、数字及单连字符（`^[a-z0-9]+(-[a-z0-9]+)*$`），须与 `catalog/registry.json` 保持一致 |
| `title` | 是 | 作品展示名称（1–80 字符） |
| `version` | 是 | SemVer 2.0.0 语义化版本号（如 `1.0.0`），建议与 Git Tag `v1.0.0` 对应 |
| `entry` | 是 | 解压根目录下的入口 HTML 相对路径（如 `index.html`），禁止以 `/` 开头或包含 `..` |
| `source_type` | 是 | 来源类型：`git_submodule`（主站子模块）或 `git_external`（外部公开仓库） |
| `category` | 否 | [作品分类](/reference/api#作品分类与可见性)，默认为 `arcade`。AI 生成且很少迭代的原型可填 `AI-Slop` |
| `artifact_url` | 条件 | Release 中 `dist.zip` 的 HTTPS 直链；填写时**必须同时提供** `sha256` |
| `sha256` | 条件 | `dist.zip` 的 64 位小写 SHA-256 校验和 |
| `download_url` | 否 | 面向玩家展示的 Release 页面或下载链接 |
| `backend` | 否 | 游戏后端接入配置，详见下方说明 |

### `backend` 后端接入配置

若作品需要联机或独立服务端，可通过 `backend` 对象声明接入模式（与主站 `game_backends` 注册表及 Traefik 统一 443 转发对齐）：

- `mode: "none"`：纯静态前端作品（默认）。
- `mode: "builtin_relay"`：复用主站内置 WebSocket 房间联机中继服务。
- `mode: "external"`：自托管独立后端，**必须提供** `health_url` 以及 `http_url` / `ws_url` 至少一项（均为 `https://` / `wss://`）。
- `mode: "managed_sandbox"`：由平台托管沙盒 Worker 运行容器，**必须提供**容器内部监听端口 `service_port`（禁止映射宿主机 `ports`），可选提供 `compose_file`。

```json
"backend": {
  "mode": "external",
  "http_url": "https://neon-drift.srv.games.luty.tech",
  "ws_url": "wss://neon-drift.srv.games.luty.tech/ws",
  "health_url": "https://neon-drift.srv.games.luty.tech/health",
  "region": "cn-bj",
  "public_visible": true
}
```

---

## 第二步：配置子仓库自动发布工作流

将主仓库中的 `catalog/templates/publish-game.yml` 复制到子仓库的 `.github/workflows/publish-game.yml`。

### 工作流执行流程

1. **监听发版事件**：推送 `v*` 标签（如 `git tag v1.0.0 && git push origin v1.0.0`）或通过 GitHub Actions 手动触发 `workflow_dispatch`。
2. **校验 `games-hub.json`**：检查 `slug`、`title`、`version`、`entry`、`source_type` 等关键字段与相对路径安全性。
3. **构建与边界检查**：
   - 若仓库根目录存在 `package.json`，自动运行 `npm ci && npm run build`。
   - 若为纯静态 HTML 或引擎预导出项目，请按实际目录调整模板中的 `env.BUILD_DIR`（默认 `dist`）。
   - 校验入口 HTML 存在、无符号链接（symlink）、文件数不超过 `1000`。
4. **打包与签名输出**：
   - 在 `BUILD_DIR` 内打包生成 `dist.zip`，确保 `index.html` 位于 ZIP 顶层。子仓库模板默认限制为 `60 MiB`，与[站内上传规则](/guide/uploading-games#体积与数量上限)相互独立。
   - 计算 `sha256sum` 生成 `dist.zip.sha256`，同时自动生成包含 `artifact_url`、`sha256`、`artifact_size_bytes`、`download_url`、`git_ref` 的完整 `games-hub.json` 资产。
5. **发布 GitHub Release**：上传 `dist.zip`、`dist.zip.sha256` 与 `games-hub.json` 至对应 Tag 的 Release。

::: tip 静态资源路径提醒
作品部署后会被挂载在版本目录中，例如 `/play-files/r3-<bundle_id>/`。请在构建配置中使用相对路径（如 Vite 设置 `base: './'`），避免以 `/` 开头的根绝对路径导致资源 404。更多打包与安全细节请参考 [作品上传与打包规范](/guide/uploading-games)。
:::

---

## 第三步：添加 Git Submodule 并登记 `catalog/registry.json`

当子仓库已完成第一个 `v*` Release 后，在 Games Hub 主仓库中执行以下操作完成接入：

### 1. 挂载 Git Submodule

在独立开发分支（Worktree）下将游戏仓库添加到 `catalog/games/<slug>`：

```bash
git submodule add https://github.com/BUPT-GMC-4399/game-neon-drift.git catalog/games/neon-drift
```

### 2. 更新 `catalog/registry.json`

在 `catalog/registry.json` 的 `games` 数组中登记该作品：

```json
{
  "$schema": "./schemas/registry.schema.json",
  "version": "1.0.0",
  "updated_at": "2026-12-03T12:00:00Z",
  "games": [
    {
      "slug": "neon-drift",
      "title": "霓虹漂移",
      "source_type": "git_submodule",
      "submodule_path": "catalog/games/neon-drift",
      "repo_url": "https://github.com/BUPT-GMC-4399/game-neon-drift",
      "default_branch": "main",
      "manifest_path": "games-hub.json",
      "pinned_version": "1.0.0",
      "pinned_tag": "v1.0.0",
      "artifact_url": "https://github.com/BUPT-GMC-4399/game-neon-drift/releases/download/v1.0.0/dist.zip",
      "sha256": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
      "download_url": "https://github.com/BUPT-GMC-4399/game-neon-drift/releases/tag/v1.0.0",
      "sync_mode": "webhook",
      "enabled": true,
      "maintainers": ["@hiki-long"]
    }
  ]
}
```

### 3. 本地校验与提交 PR

- 校验 `catalog/registry.json` 与子仓库 `games-hub.json` 语法及 Schema 合法性（确保 `slug`、`repo_url`、`submodule_path` 与 `.gitmodules` 完全一致）。
- 若修改了文档，在 `docs/` 下运行 `npm run build` 确认构建无报错。
- 发起 PR 合入 `main` 后，游戏会登记到团队目录。当前在广场上线试玩仍需[上传游戏](/guide/uploading-games)。
