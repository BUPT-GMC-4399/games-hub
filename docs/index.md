---
layout: home
title: BUPT GAMES HUB 文档
titleTemplate: false

hero:
  name: BUPT GAMES HUB
  tagline: 单文件 HTML 与多文件 ZIP 即传即玩、隔离沙盒运行、内置房间联机协议与 MCP 作品管理。
  image:
    src: /games-hub-icon.png
    alt: BUPT GAMES HUB 标志
  actions:
    - theme: brand
      text: 快速上手
      link: /guide/getting-started
    - theme: alt
      text: 活动与 Game Jam
      link: /guide/events
    - theme: alt
      text: 游戏联机协议
      link: /multiplayer/
    - theme: alt
      text: MCP 接入
      link: /mcp/

features:
  - title: 上传与分发
    details: 支持 HTML 和 ZIP 网页游戏试玩。登录后可下载 Windows EXE 和 Android APK。
    link: /guide/uploading-games
    linkText: 查看上传规范
  - title: 主流引擎无缝导出
    details: 涵盖纯 HTML5 Canvas、Vite、Three.js、Phaser、Godot 与 Unity WebGL 的相对路径与画布适配要点。
    link: /guide/engines-and-export
    linkText: 引擎导出建议
  - title: 隔离沙盒安全边界
    details: 试玩 iframe 禁用 allow-same-origin，与主站 Cookie 彻底隔离，同时提供跨域静态资源与手柄/全屏权限。
    link: /guide/sandbox-and-security
    linkText: 了解沙盒边界
  - title: 内置房间联机服务
    details: 通过 MessageChannel 换取一次性联机票据，接入 WebSocket 房间广播，无需自建服务器即可实现 2–8 人联机。
    link: /multiplayer/
    linkText: 接入联机协议
  - title: MCP 作品管理
    details: 通过 /mcp 搜索公开作品并获取试玩入口，或用个人令牌上传和编辑自己的作品。
    link: /mcp/
    linkText: 配置 MCP 客户端
  - title: 一体化轻量部署
    details: Rust 静态二进制与前端、纯静态文档同打入 FROM scratch 极简镜像，单容器配合 PostgreSQL 即可上线。
    link: /reference/deployment
    linkText: 查看部署指南
---

<div class="gh-home-links">
  <a class="gh-home-pill" href="/" target="_self">打开 BUPT GAMES HUB 游戏广场 →</a>
  <a class="gh-home-pill" href="/manage/games/new" target="_self">上传你的第一款作品 →</a>
</div>
