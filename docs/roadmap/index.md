---
title: 演进路线图与多人改造 Todolist
---

# 演进路线图与多人改造 Todolist

本文档统筹 **Games Hub** 向**「网页版 Steam」**演进的架构改造与多人并行开发任务。所有任务按模块与依赖拆分，方便团队成员认领、并行开发，并持续追踪**每个人具体做了什么**。

---

## 1. 演进目标与架构原则

1. **主仓库轻量、多源分发**：团队共建与官方游戏通过 `.gitmodules` 做源码索引，各游戏仓库独立构建并发布 `dist.zip` 到 Release，由主站按需拉取 ZIP 校验解压落盘，不把游戏源码与构建产物塞进主仓库或 `FROM scratch` 镜像。
2. **站内上传与自动发布**。服务器保存社区游戏的主版本。启用[GitHub 同步](/guide/uploading-games#自动发布-github-release)后，后台将符合条件的作品包发布到组织私有仓库的 Release。团队目录单独维护。
3. **单游戏零停机热更新**：引入不可变版本记录（`game_releases`）与旧包体宽限期回收（Graceful GC），无论是上传新包体还是子仓库单独触发更新，均只原子切换单个游戏的 `bundle_id`，不影响主站运行与正在游玩的玩家。
4. **支持有后台的沙盒与外部后端发现（Traefik 统一转发）**：
   - 多游戏独立后端统一采用 **Docker 内部网络隔离 + Traefik v3 统一 443 端口反向代理**，游戏后端容器不映射宿主机端口，从根源消除端口冲突并自动签发 HTTPS/WSS 证书（同机容器与跨机外部后端均由 Traefik 承接流量）。
   - 主站专注做控制面：负责外部后端注册表、健康探测、对外服务发现查询及 `JWKS` 跨服务玩家身份验签，并升级内置联机大厅与云存档；后续阶段引入独立容器化沙盒后端节点。
5. **守住安全红线**：始终保持试玩 `<iframe>` 禁用 `allow-same-origin`、会话 Cookie 隔离在 `HttpOnly; Path=/api`、ZIP 解包安全校验与主站容器最小权限（`FROM scratch` + `cap_drop: [ALL]`）。

### 目标架构总览

```text
+-----------------------------------------------------------------------+
|  玩家与创作者端                                                        |
|  主站 SPA (games.luty.tech)  <--postMessage/SDK-->  游戏隔离沙盒 iframe |
|  开发者 CLI / 子仓库 CI                                                |
+-------------------------------+---------------------------------------+
                                | (统一 443 HTTPS / WSS)
                                v
+-----------------------------------------------------------------------+
|  Traefik v3 边缘反向代理层 (统一 TLS 证书与端口路由，零端口冲突)      |
|  - games.luty.tech        -> Games Hub 主站控制面                     |
|  - <slug>.srv.games...    -> 同机游戏后端容器 / 跨机外部游戏服务器    |
+---------------+-----------------------------------+-------------------+
                |                                   |
                v                                   v
+-----------------------------------+  +--------------------------------+
|  Games Hub 控制面 (Rust + Poem)   |  |  外部仓库与游戏后端            |
|  - 商店 / 社区 / 管理 API         |  |  - 独立游戏 Git 仓库           |
|  - 认证与 JWKS 签发 (Ed25519 JWT) |  |    (.gitmodules + Release ZIP) |
|  - 多源同步与热更新引擎           |  |  - 同机容器 / 跨机游戏后端     |
|  - 后端注册表与健康探测 / 查询    |  |    (通过 JWKS 无状态验签)      |
|  - Platform SDK API (云存档/榜单) |  |  - 独立托管沙盒 Worker 节点    |
|  - 内置联机中继 WS                |  +--------------------------------+
+---------------+-------------------+
                |
                v
+-----------------------------------+
|  持久化与分发层 (与 Git 彻底解耦) |
|  - PostgreSQL 16                  |
|  - 本地数据卷 DATA_DIR / S3       |
|    (不可变 bundles/<bundle_id>)   |
+-----------------------------------+
```

---

## 2. 多人认领与「进展必须更新」协作规范

::: warning 强制约定：谁做了什么，必须同步更新本文档
为避免多人协作信息失真、重复造轮子或进度黑盒，**每位贡献者在认领、推进或完成任务时，都必须在本文档留下明确记录**：
:::

1. **认领任务时**：挑选状态为 `待认领` 且前置依赖已完成的任务，先将对应任务行的 **「认领人」改为 `@你的GitHubID`**、**「状态」改为 `开发中`**（可在 Issue 留言或在首个提交中同步修改）。
2. **提交 PR / 阶段性产出时（必做）**：
   - 在同一个 PR 中，同步更新对应任务行的 **「状态」**（`PR 审核中` 或 `已完成`）与 **「关联 PR」**。
   - **必须在文末 [第 8 节「个人进展与贡献记录」](#_8-个人进展与贡献记录谁做了什么) 中新增一条记录**，写清楚：**日期、贡献者、任务 ID、具体做了什么（改动摘要与交付物）、关联 PR**。
   - 即使只完成了一个大任务中的子步骤，也要如实写明「已完成部分」与「剩余待办」，方便他人接力。
3. **开发与验证规范**：
   - 基于最新 `origin/main` 在独立 Worktree 开发（详见仓库 `.agents/rules/worktree-and-mr.md` 与 `CONTRIBUTING.md`），分支命名如 `feat/t101-game-releases`，严禁直推 `main`。
   - 修改后端接口、数据结构或上传限制时，须同步更新 `frontend/src/api.ts` 及相关页面。
   - 提交前按改动范围运行真实校验：
     - 后端：`cargo fmt --check`、`cargo test --locked`、`cargo clippy --all-targets -- -D warnings`
     - 前端：`npm run build`
     - 文档：`npm run build`（在 `docs/` 下执行）
   - PR 标题遵循常规提交前缀 + 中文说明，如 `feat(games): 新增 game_releases 版本表与一键回滚 (T-101)`。

> 状态说明：`待认领` · `开发中` · `PR 审核中` · `已完成`

---

## 3. Milestone 1：多源分发、不可变版本与零停机热更新

> **目标**：打通「本地上传」与「Git Submodule / 外部仓库」双轨来源，建立不可变版本发布体系，实现主站拉取 ZIP 解压落盘与单游戏零停机热更新。

| ID | 任务名称 | 优先级 | 模块 | 前置依赖 | 状态 | 认领人 | 关联 PR |
| :--- | :--- | :---: | :--- | :--- | :---: | :---: | :---: |
| `T-101` | 新增 `game_releases` 版本表与一键回滚能力 | P0 | `backend` `frontend` | 无 | 待认领 | - | - |
| `T-102` | 旧 `bundle_id` 宽限期延迟回收与孤儿文件 GC | P0 | `backend` | `T-101` | 待认领 | - | - |
| `T-103` | 区分 `source_type`（本地上传 vs Git 仓库）与下载链接展示 | P0 | `backend` `frontend` | `T-101` | 待认领 | - | - |
| `T-104` | 建立 `catalog/` Submodule 清单规范与 `games-hub.json` 契约 | P0 | `docs` `deploy` | 无 | 已完成 | @hiki-long | - |
| `T-105` | 单游戏异步拉取 ZIP 同步引擎与 GitHub Webhook 热更新接口 | P0 | `backend` | `T-103` `T-104` | 开发中 | @hiki-long | - |
| `T-106` | 不可变静态资源强缓存（`immutable`）与传输优化 | P1 | `backend` | `T-101` | 待认领 | - | - |

### Milestone 1 验收标准（DoD）

- **`T-101` 版本表与一键回滚**
  - 新增迁移创建 `game_releases` 表（`id`, `game_id`, `version`, `bundle_id`, `kind`, `entry_file`, `file_size_bytes`, `commit_sha`, `changelog`, `created_at`），`games` 表增加 `current_release_id`。
  - 每次上传或同步新包体生成新版本记录，并原子更新 `games.current_release_id` 与 `bundle_id`。
  - 提供 `GET /api/games/:slug/releases` 与 `POST /api/my-games/:id/releases/:release_id/activate` 实现秒级回滚；作品管理页支持查看版本历史与切换版本。
- **`T-102` 延迟回收与孤儿文件 GC**
  - 移除 `save_game` 事务提交后立即同步删除旧 `bundle_id` 目录的行为，改为记录 `retired_at`（默认保留最近 3 个历史版本，且已淘汰目录至少保留 24 小时宽限期），防止在线玩家分片资源 404。
  - 启动后台定时任务清理超期未引用目录，并支持扫描清理磁盘孤儿目录（Orphan GC）。
- **`T-103` 来源隔离与下载链接**
  - `games` 表新增 `source_type`（`upload` | `git_submodule` | `git_external`）、`repo_url`、`download_url`、`git_ref`。
  - 站内上传的游戏使用服务器 `DATA_DIR` 中的包体。详情页与卡片可展示作品来源、源码仓库链接及发行包下载链接。
- **`T-104` Submodule 清单与发布契约**
  - 制定 `catalog/registry.json` 与子仓库 `games-hub.json` Schema，明确 `.gitmodules` 仅做源码索引与版本锁，实际部署产物通过各子仓库 CI 发布 `dist.zip` 到 Release。
  - 提供标准子仓库 GitHub Actions 发布工作流模板。
- **`T-105` 单游戏拉取 ZIP 同步引擎与 Webhook**
  - 实现 `POST /api/games/:slug/sync`（管理员 / Token 鉴权）与 `POST /api/webhooks/github`（`X-Hub-Signature-256` HMAC 验签）。
  - 后台异步下载指定 `artifact_url`（校验 SHA-256、体积上限与 Zip Slip / 符号链接安全检查）→ 解压落盘至新 `bundle_id` → 写入新 `game_releases` → 原子切换，**全程不重启主站、不影响其他游戏**。
- **`T-106` 不可变资源强缓存**
  - `/play-files/:bundle_id/*path` 对已发布的不可变 `bundle_id` 资源返回 `Cache-Control: public, max-age=31536000, immutable`（保留现有 CORS/CORP 与 `nosniff` 头）。

---

## 4. Milestone 2：外部后端发现、Traefik 转发与 JWKS 认证

> **目标**：通过 Traefik v3 统一 443 转发解决多游戏后端端口冲突与 HTTPS/WSS 接入；主站提供后端注册、健康探测、对外查询与 `JWKS` 玩家身份认证，并升级内置联机大厅。

| ID | 任务名称 | 优先级 | 模块 | 前置依赖 | 状态 | 认领人 | 关联 PR |
| :--- | :--- | :---: | :--- | :--- | :---: | :---: | :---: |
| `T-201` | 游戏后端注册表（`game_backends`）与配置管理页 | P0 | `backend` `frontend` | 无 | 待认领 | - | - |
| `T-202` | 外部后端健康探测与对外服务发现查询 API | P0 | `backend` `frontend` | `T-201` | 待认领 | - | - |
| `T-203` | `/.well-known/jwks.json` 与短期玩家身份 JWT 签发 | P0 | `backend` `frontend` | 无 | 待认领 | - | - |
| `T-204` | Traefik 统一转发模板与游戏后端容器接入规范 | P0 | `deploy` `docs` | 无 | 已完成 | @hiki-long | #25 |
| `T-205` | 内置联机服务升级：公开大厅、房间元数据与断线宽限 | P1 | `backend` `docs` | 无 | 已完成 | @hiki-long | 待关联 |
| `T-206` | 独立托管沙盒后端 Worker 节点与动态路由调度 | P2 | `backend` `deploy` | `T-201` `T-203` `T-204` | 待认领 | - | - |

### Milestone 2 验收标准（DoD）

- **`T-201` 后端注册表**
  - 新增 `game_backends` 表，支持 `mode`（`none` | `builtin_relay` | `external` | `managed_sandbox`）、`http_url`、`ws_url`、`health_url`、`status_url`、`region`、`public_visible`。
  - 创作者在作品管理页可配置并测试外部后端接入点。
- **`T-202` 健康探测与对外查询 API**
  - 定时探测已注册外部后端健康状态与延迟（带严格 SSRF 防护，拒绝私网/回环地址，管理员白名单除外）。
  - 提供公开查询接口 `GET /api/games/:slug/backend` 与 `GET /api/backends`（同步暴露给 MCP 工具与试玩页状态徽章）。
- **`T-203` JWKS 与跨服务玩家身份 JWT**
  - 后端使用 Ed25519 密钥对签发短期玩家身份 JWT（`sub`、`username`、`display_name`、`game_id`、`aud: slug`、`exp: +5min`），公开 `GET /.well-known/jwks.json`。
  - `PlayPage.tsx` 通过 `MessageChannel` 响应 `games-hub:identity-token` 请求，使外部服务器后端无需接入主站数据库即可验签玩家身份。
- **`T-204` Traefik 统一转发与零端口冲突接入规范**
  - 在 `deploy/` 提供标准化的游戏后端 Docker Compose 模板与 Traefik File Provider 外部转发配置示例：
    - 同机多游戏后端接入 `traefik-net`，容器内部自由监听任意端口、**禁止映射宿主机 `ports:`**，由 Traefik 按 `<slug>.srv.games.luty.tech` 子域名（或 `/srv/<slug>/*` 路径）统一 443 转发并自动签发 TLS 证书；
    - 跨机外部后端支持通过 Traefik File Provider 转发或直连自有 HTTPS/WSS 域名；
  - 补充 `Origin: null` CORS 放行与 WebSocket 转发配置文档。
- **`T-205` 内置联机大厅升级**
  - 扩展 `backend/src/multiplayer.rs`：支持公开/私密房间、按游戏查询公开房间列表、自定义房间 metadata、房主标识与短时断线重连宽限期。
- **`T-206` 独立托管沙盒后端 Worker 节点**
  - 独立部署 Runtime Worker 节点运行带资源限额与隔离网络的游戏后端容器，通过 Traefik 动态路由暴露 `<slug>.srv.games.luty.tech`，由主站控制面 API 启停与查询状态，**严禁向主站容器挂载 Docker Socket**。

---

## 5. Milestone 3：Games Hub Web SDK 与 Steam 级社区体验

> **目标**：将平台能力封装为标准化 JS SDK，彻底解决沙盒禁用 `allow-same-origin` 下无法存档的痛点，完善商店与社区体验。

| ID | 任务名称 | 优先级 | 模块 | 前置依赖 | 状态 | 认领人 | 关联 PR |
| :--- | :--- | :---: | :--- | :--- | :---: | :---: | :---: |
| `T-301` | 官方轻量 JS SDK（`@games-hub/sdk`）与文档示例 | P0 | `sdk` `frontend` `docs` | `T-203` | 待认领 | - | - |
| `T-302` | 跨设备云存档 API（解决沙盒无 `localStorage` 痛点） | P0 | `backend` `frontend` | `T-301` | 待认领 | - | - |
| `T-303` | 官方排行榜与成就系统（Leaderboards & Achievements） | P1 | `backend` `frontend` | `T-301` | 待认领 | - | - |
| `T-304` | 游玩时长统计、实时在线人数与个人「我的游戏库」 | P1 | `backend` `frontend` | 无 | 待认领 | - | - |
| `T-305` | Steam 风格评测系统（推荐/不推荐 + 游玩时长）与更新日志流 | P1 | `backend` `frontend` | `T-101` `T-304` | 待认领 | - | - |
| `T-306` | 游戏专题合集与多维度发现广场 | P2 | `backend` `frontend` | 无 | 待认领 | - | - |

### Milestone 3 验收标准（DoD）

- **`T-301` 官方 Web SDK**：零依赖、支持 `<script>` 与 ESM 引入，封装 `sdk.auth.getToken()`、`sdk.backend.resolve()`、`sdk.cloudSave.get/set()`、`sdk.leaderboard.submit/list()`、`sdk.multiplayer.*`。
- **`T-302` 云存档服务**：新增 `game_saves` 表（按 `(user_id, game_id, slot)` 唯一，带 `version` 乐观锁与单槽位体积上限），通过沙盒 `MessageChannel` 桥接实现跨设备存档。
- **`T-303` 排行榜与成就**：支持按作品配置榜单与成就元数据、防刷频控及用户主页成就墙展示。
- **`T-304` 游玩时长与我的游戏库**：试玩页心跳统计累计游玩时长与实时在线人数；新增个人「我的游戏库」页（收藏、最近游玩、时长排序）。
- **`T-305` 评测与更新日志**：支持「推荐 / 不推荐」评分汇总与游玩时长展示；作品页独立呈现 Release Changelog。
- **`T-306` 专题合集**。在已有[活动与 Game Jam](/guide/events)报名、投稿和作品展示的基础上，支持创建带封面、简介和自定义收录顺序的专题合集。

---

## 6. Milestone 4：现代引擎兼容、存储扩展与开发者生态

> **目标**：支持重度 WebGL / WASM 引擎与大包体分发，完善开发者工具链与生产运维治理。

| ID | 任务名称 | 优先级 | 模块 | 前置依赖 | 状态 | 认领人 | 关联 PR |
| :--- | :--- | :---: | :--- | :--- | :---: | :---: | :---: |
| `T-401` | 独立内容子域名（`play.*`）与可选 `COOP/COEP` 隔离开关 | P1 | `backend` `deploy` | `T-106` | 待认领 | - | - |
| `T-402` | `AssetStore` 存储抽象层（支持本地卷与 S3/R2 对象存储） | P1 | `backend` | `T-102` | 待认领 | - | - |
| `T-403` | 个人访问令牌（PAT）与开发者 CLI 工具（`ghub`） | P1 | `backend` `cli` | `T-101` | 待认领 | - | - |
| `T-404` | 内容举报、管理员审核下架与审计日志 | P1 | `backend` `frontend` | 无 | 待认领 | - | - |
| `T-405` | 生产数据卷备份/恢复脚本与基础监控指标导出 | P2 | `deploy` `backend` | 无 | 待认领 | - | - |
| `T-406` | `seed.rs` 示例作品迁移为标准外部/独立示例模板 | P2 | `backend` `examples` | `T-104` | 待认领 | - | - |

### Milestone 4 验收标准（DoD）

- **`T-401` 独立子域名与 COOP/COEP**：支持配置 `PLAY_ORIGIN` 独立游戏资源域名，按作品开关下发 `COOP: same-origin` 与 `COEP: require-corp`，解锁 Godot 4 / Unity WebGL 多线程（`SharedArrayBuffer`）。
- **`T-402` 存储抽象层**：抽离 `AssetStore` Trait，默认保留 `LocalFsStore`，新增可选 `S3Store`（兼容 Cloudflare R2 / MinIO）。
- **`T-403` PAT 与开发者 CLI**：支持生成 `games:publish` 作用域的 Personal Access Token；提供 `ghub` CLI 支持本地校验与一键发版。
- **`T-404` 内容治理与审计**：增加举报入口、管理员审核下架与操作审计日志表。
- **`T-405` 备份与可观测性**：提供 `deploy/backup-data.sh`（备份 PostgreSQL + `DATA_DIR`）与基础运行指标。
- **`T-406` 内置示例解耦**：将 `backend/src/seed.rs` 中硬编码的 HTML 迁出为独立示例模板。

---

## 7. 首期冲刺推荐认领顺序

如果 3–5 人并行起步，建议优先认领以下零阻塞或强主干任务：

1. **`T-101`**：`game_releases` 版本表与一键回滚（热更新与多源分发的数据底座）
2. **`T-104`**：`catalog/` Submodule 清单与 `games-hub.json` 规范（锁定子仓库协作契约）
3. **`T-201` + `T-202`**：外部后端注册表、健康探测与对外查询 API
4. **`T-203`**：`/.well-known/jwks.json` 与玩家身份 JWT
5. **`T-301` + `T-302`**：`@games-hub/sdk` 与跨设备云存档

---

## 8. 个人进展与贡献记录（谁做了什么）

::: tip 更新模板（每次提交 PR 时按最新日期倒序追加到表头）
`| YYYY-MM-DD | @你的GitHubID | T-xxx | 简明写清楚你具体做了什么、新增了哪些接口/页面/脚本、是否还有遗留项 | #PR编号 |`
:::

| 日期 | 贡献者 | 任务 ID | 具体做了什么（变更摘要与进展） | 关联 PR |
| :--- | :--- | :---: | :--- | :---: |
| 2026-12-30 | @hiki-long | T-105 部分 | 组织公开仓库支持 HTML 和静态子目录同步、Push 通知、定时复查和回滚。HTML、ZIP、EXE 和封面原文件默认不限制体积，各自容量由 JSON 配置。目录注册表自动拉取 Release ZIP 仍待实现。 | 待关联 |
| 2026-12-03 | @hiki-long | T-205 | 升级 `backend/src/multiplayer.rs`：向后兼容扩展 `create`（`public` 与 `≤ 1 KiB` 的 `metadata`）、新增 `list_rooms` 公开房间大厅查询、扩展 `Room`/`ServerMessage::Room`（`host_id` 离房自动顺延、`public`、`metadata`）并补充单元测试；同步更新 `docs/multiplayer/index.md` 协议文档（断线重连宽限期留待后续迭代） | 待关联 |
| 2026-12-03 | @hiki-long | T-204 | 新增同机容器 Compose 模板 `deploy/templates/game-backend.compose.yaml` 与跨机 File Provider 模板 `deploy/templates/traefik-external-backend.yaml`（统一 `traefik-net` / `websecure` / `letsencrypt` 与 `Origin: null` CORS），编写接入指南 `docs/guide/game-backend-routing.md` 并接入文档侧边栏 | #25 |
| 2026-12-03 | @hiki-long | T-104 | 新增 `catalog/registry.json` 初始清单、`catalog/schemas/games-hub.schema.json` 与 `catalog/schemas/registry.schema.json` 标准 JSON Schema、`catalog/templates/publish-game.yml` 子仓库 Release 构建模板，以及 `docs/guide/catalog-and-submodule.md` 中文指南并接入文档侧边栏 | #24 |
| 2026-12-03 | 初始规划 | - | 完成 Games Hub 现状架构诊断，制定 4 个 Milestone 共 24 项多人改造 Todolist 与协作更新规范，接入文档站导航 | #21 |
