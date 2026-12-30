# 快速上手

**Games Hub** 是一个面向网页端独立游戏创作者的共建集成与试玩社区。只要你的作品能在现代浏览器中运行，就可以将其打包上传，立刻生成可分享的隔离试玩页。

## 核心能力一览

- **即传即玩**：支持单个 `.html` 文件或包含资源、脚本与 WASM 的 `.zip` 工程包。
- **Windows 作品**支持上传独立 EXE，发布后登录玩家可下载。桌面端提供校验、启动和频道语音。
- **草稿与版本迭代**：支持先保存草稿、反复完善标题/封面/介绍与替换游戏包体，准备就绪后再公开发布。
- **[自动发布 GitHub Release](/guide/uploading-games#自动发布-github-release)** 启用后，站点会将已绑定 GitHub 的作者在表空间发布的网页包、EXE 和 APK 同步到组织私有仓库，包括已有作品。仅组织成员可查看仓库和下载 Release 附件。
- **创作者社区**：提供点赞、评论（作者可管理作品评论）、关注创作者、「我的看板」数据概览与个人主页。
- **[活动与 Game Jam](/guide/events)** 支持活动报名、限时投稿和参赛作品展示。管理员可以创建和编辑活动。
- **内置联机与 MCP**支持 2–8 人 WebSocket 房间。AI 助手可以通过 MCP 查询公开作品，也可以用个人令牌上传和编辑作品。

## 三步发布你的第一款游戏

### 1. 注册或登录账号

在主站右上角点击 **登录 / 注册**：

- **用户名密码注册**：创建本地账号，密码使用 Argon2id 哈希存储，登录态保存在 `HttpOnly` 会话 Cookie 中。
- **GitHub 快捷登录**：当站点管理员在「管理员配置」中启用了 GitHub OAuth 时，可直接通过 GitHub 登录，或在「个人配置」中绑定/解绑 GitHub 账号。

### 2. 准备游戏文件

- **单文件作品**可将 HTML、CSS 和 JavaScript 写在一个 `.html` 文件中。
- **多文件工程**请将 `index.html` 和相对路径引用的静态资源打成 `.zip`。解压后最多 1000 个文件，默认总大小不超过 2 GiB。
- **Windows 游戏**请将运行所需资源打包到单个 `.exe` 中，可独立发布或作为网页游戏的下载附件。

::: tip 先用内置或示例作品体验
首次空库启动时，Games Hub 会自动初始化两款单 HTML 示例作品（《霓虹漂移》与《轨道节拍》）。仓库的 [`examples/multiplayer-tic-tac-toe.html`](https://github.com/BUPT-GMC-4399/games-hub/blob/main/examples/multiplayer-tic-tac-toe.html) 还提供了一个可直接上传体验的双人联机井字棋单文件示例。
:::

### 3. 创建、预览与发布

1. 点击顶部导航栏的 <a href="/manage/games/new" target="_self"><strong>上传作品</strong></a>。
2. 填写标题、简介和作品分类。对于由 AI 生成且很少迭代的原型，选择 [AI-Slop](/guide/uploading-games#作品分类)。
3. 上传游戏文件和可选的封面图。站内上传的 HTML、ZIP 原文件、EXE 和封面默认均无单文件大小上限。详见[上传规范](/guide/uploading-games#体积与数量上限)。
4. 选择「保存草稿」或「发布作品」。发布后，作品按所选分类和空间展示。

## 试玩快捷键与反馈

点击游戏画面后，按 <kbd>F11</kbd> 切换全屏。平台将 <kbd>Esc</kbd> 留给游戏菜单。没有键盘时，点击「全屏游玩」铺满窗口，点击右上角的收起按钮返回。

按 <kbd>Shift</kbd> + <kbd>&#96;</kbd>（通常是数字 1 左边的键）或点击「控制台」。再次按组合键或按 <kbd>Esc</kbd> 关闭控制台，回到游戏。

- 登录后可发送文字建议。AI-Slop 作品仅接收建议，打开控制台时不会截取画面。
- 其他作品还支持「报告 Bug」。打开控制台时会自动截取游戏画面。请描述复现步骤，确认截图中没有隐私信息后提交。如截图失败，可点击「重新截取当前画面」。
- 作者可以在「我的看板 → 玩家反馈」中按作品筛选并查看截图。反馈和截图仅对作者开放。

## 常用页面入口

| 页面 | 路径 | 说明 |
| :--- | :--- | :--- |
| 游戏广场 | <a href="/" target="_self"><code>/</code></a> | 浏览和搜索已发布的常规作品 |
| AI-Slop | <a href="/ai-slop" target="_self"><code>/ai-slop</code></a> | 浏览和上传 AI 生成的游戏初稿 |
| 活动广场 | <a href="/events" target="_self"><code>/events</code></a> | 报名活动、提交和试玩 Game Jam 作品 |
| 活动管理 | <a href="/admin/events" target="_self"><code>/admin/events</code></a> | 管理员创建活动、查看报名名单和管理投稿 |
| 作品试玩页 | `/play/<slug>` | 在沙盒中试玩作品，支持重开、全屏、反馈、点赞与评论 |
| 我的看板 | <a href="/dashboard" target="_self"><code>/dashboard</code></a> | 管理作品、替换包体、查看玩家反馈和互动统计 |
| 个人配置 | <a href="/settings" target="_self"><code>/settings</code></a> | 修改昵称、简介、头像、密码与 GitHub 账号绑定 |
| 公开主页 | `/u/<username>` | 展示创作者已发布作品、点赞收藏与关注数据 |
| 文档中心 | [`/docs/`](/) | 本纯静态文档站，随主站同域部署 |
