# Games Hub

Web 端游戏作品共建集成站，支持用户注册登录、上传单文件 HTML 或多文件 ZIP 工程（Three.js / Canvas / Godot / Unity WebGL 等）即传即玩，并提供点赞、评论、创作者关注与个人主页等社区功能。

## 技术栈

- **后端**：Rust · Poem 3 · SQLx · PostgreSQL 16 · Argon2id
- **前端**：React 19 · TypeScript · Vite · Tailwind CSS v4 · Lucide Icons
- **部署**：Docker (`FROM scratch` 静态 musl 二进制) · Traefik v3 HTTPS · GitHub Actions Tag 自动发布

## 核心功能

- **多格式游戏上传**：支持单 `.html`/`.htm`（≤20MB）与多文件 `.zip` 工程包（≤60MB，自动防护 Zip Slip、自动剥离单层顶层目录并定位 `index.html`），支持自定义封面或自动生成街机封面。
- **沙盒安全试玩**：所有作品通过独立隔离 `sandbox` iframe 加载（无 `allow-same-origin`，保护用户 Cookie/登录态），支持重开、影院宽屏与全屏游玩。
- **社区与社交**：账号注册/登录、作品点赞、评论互动（支持作者管理评论）、创作者关注与「我的关注」订阅流、创作者主页与资料编辑。
- **内置开箱示例**：首次空库启动自动初始化 2 款可立即试玩的单 HTML 小游戏。

## 本地开发

```bash
# 1. 启动本地 PostgreSQL
docker compose up -d

# 2. 启动 Rust 后端
cd backend
DATABASE_URL=postgres://games_hub:games_hub_dev_password@127.0.0.1:5432/games_hub cargo run

# 3. 启动 Vite 前端（已配置 API / 静态资源代理）
cd frontend
npm install
npm run dev
```

## 打 Tag 自动部署到 `luty-server`

推送 `v*` 标签即可触发 `.github/workflows/release-deploy.yml`：自动完成测试、编译静态 Linux musl 二进制、构建前端并推送至服务器部署。

```bash
git tag v0.1.0
git push origin v0.1.0
```
