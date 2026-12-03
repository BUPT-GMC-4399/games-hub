# 游戏后端接入与 Traefik 统一转发

当作品需要超越纯静态前端或内置房间中继、引入独立游戏后端（如实时物理同步服、自定义排行榜、持久化世界服务或跨服联机房）时，Games Hub 统一通过边缘的 **Traefik v3** 反向代理在 `443` 端口承接所有游戏后端流量，并为每个游戏分配独立子域名：

- HTTP API：`https://<slug>.srv.<APP_DOMAIN>`（例如 `https://demo.srv.games.luty.tech`）
- WebSocket：`wss://<slug>.srv.<APP_DOMAIN>`

仓库在 [`deploy/templates/`](https://github.com/BUPT-GMC-4399/games-hub/tree/main/deploy/templates) 下提供了两套标准配置模板，分别对应**同机 Docker 容器接入**与**跨机外部服务器接入**。

---

## 为什么不映射宿主机端口？

在传统多服务部署中，如果每个游戏后端都通过 `ports: ["9001:8080"]`、`ports: ["9002:8080"]` 占用宿主机端口，很快会遇到四类问题：

1. **端口冲突与分配混乱**：多个游戏共用同一台宿主机时，需要人工维护端口台账，稍有不慎就会冲突启动失败。
2. **缺少统一 HTTPS / WSS**：浏览器在 HTTPS 主站页面内禁止连接明文 `http://` 或 `ws://`（Mixed Content 拦截），为每个端口单独挂证书维护成本极高。
3. **防火墙与攻击面扩大**：直接暴露宿主机端口会绕过边缘限流、TLS 终结与统一访问控制。
4. **域名与路径耦合**：客户端写死 `IP:端口` 后难以迁移服务器或切换节点。

### Traefik 统一转发方案

与主站 [`deploy/compose.server.yaml`](https://github.com/BUPT-GMC-4399/games-hub/blob/main/deploy/compose.server.yaml) 保持一致，所有游戏后端均接入同一个外部 Docker 网络 `traefik-net`，由 Traefik 在 `websecure`（`443` 端口）通过 `Host()` 规则按子域名分发：

```text
玩家浏览器 (沙盒 iframe, Origin: null)
        │
        │  HTTPS / WSS (统一 443 端口)
        ▼
┌───────────────────────────────────────────────────────────┐
│  Traefik v3 (websecure + letsencrypt)                     │
│  ├─ games.luty.tech            ──► Games Hub 主站容器      │
│  ├─ alpha.srv.games.luty.tech  ──► 同机容器 alpha:8080     │
│  └─ demo.srv.games.luty.tech   ──► 外部节点 203.0.113.10   │
└───────────────────────────────────────────────────────────┘
         │ (traefik-net 内网直连)          │ (内网隧道 / 受限 HTTP)
         ▼                                ▼
  同机容器（无 ports 映射）          跨机外部游戏服务器
```

- **彻底零端口冲突**：所有同机游戏容器内部都可以统一监听 `8080`（或任意端口），**不向宿主机暴露 `ports:`**；Traefik 通过 `traefik-net` 内的容器 IP 直接转发到 `loadbalancer.server.port`。
- **自动签发证书**：复用主站 `websecure` 入口与 `letsencrypt` 证书解析器，新游戏上线即可自动获取 HTTPS 与 WSS 证书。

---

## 方案一：同机 Docker 容器接入步骤

适用于将游戏后端容器部署在主站同一台服务器上，模板位于 `deploy/templates/game-backend.compose.yaml`。

### 1. 前置准备

- **DNS 解析**：在域名服务商配置泛解析 `*.srv.<APP_DOMAIN>`（或针对单作品配置 `<slug>.srv.<APP_DOMAIN>`）指向主站服务器公网 IP。
- **共享网络**：确认主站部署创建的外部网络 `traefik-net` 已存在（可通过 `docker network ls | grep traefik-net` 检查）。

### 2. 复制模板并配置环境变量

为当前游戏创建独立目录（例如 `/opt/game-backends/<slug>/`），复制 `deploy/templates/game-backend.compose.yaml` 为 `compose.yaml`，并在同目录创建 `.env`：

```dotenv
APP_DOMAIN=games.luty.tech
GAME_SLUG=my-game
GAME_IMAGE=ghcr.io/your-org/my-game-server:v1.0.0
GAME_PORT=8080
```

### 3. 核对关键约束与安全加固

模板默认启用了与主站一致的最小权限与资源隔离配置，接入时请保持以下基线：

| 配置项 | 模板默认值 | 说明 |
| :--- | :--- | :--- |
| 宿主机端口 | **禁止设置 `ports:`** | 仅通过 `traefik-net` 由 Traefik 内网访问容器 |
| 路由规则 | ``Host(`${GAME_SLUG}.srv.${APP_DOMAIN}`)`` | 复用 `websecure` 与 `letsencrypt`，自动覆盖 HTTPS / WSS |
| 唯一命名 | `game-${GAME_SLUG}` | 路由、服务与中间件名均绑定 `GAME_SLUG`，避免多游戏互相覆盖 |
| 权限隔离 | `cap_drop: [ALL]`、`no-new-privileges:true` | 禁止提权，默认非 root 用户（`1000:1000`）与只读根文件系统 |
| 资源限额 | `cpus: 0.5`、`mem_limit: 256m` | 按游戏实际负载调整，防止单游戏耗尽宿主机资源 |
| 健康检查 | `healthcheck` | 容器异常时阻止 Traefik 继续把流量打入不健康实例 |

::: tip 若后端需要写入本地状态或附带数据库
- 临时文件可直接使用模板预设的 `/tmp` `tmpfs` 挂载；持久化数据请额外挂载具名卷。
- 如果游戏后端需要专属 Redis / PostgreSQL，请把数据库挂在模板中的 `isolated`（`internal: true`）网络下，**不要**把数据库加入 `traefik-net`。
:::

### 4. 启动与验证

使用 `-p game-<slug>` 为每个游戏指定独立的 Compose 项目名后启动：

```bash
docker compose -p game-my-game -f compose.yaml --env-file .env up -d
docker compose -p game-my-game ps
```

确认容器状态变为 `healthy` 后，即可通过 `https://my-game.srv.games.luty.tech` 与 `wss://my-game.srv.games.luty.tech` 访问。

---

## 方案二：跨机外部后端接入步骤

当游戏后端运行在另一台物理机、GPU 节点或独立游戏服务器上，且该服务器仅暴露 `http://<EXTERNAL_IP>:<PORT>`（尚未配置域名与 TLS 证书）时，可通过主站 Traefik 的 **File Provider** 将其统一代理到 `443` 端口，模板位于 `deploy/templates/traefik-external-backend.yaml`。

### 1. 确认 Traefik 开启 File Provider

确保主站 Traefik 静态配置启用了动态文件目录监听，例如：

```yaml
providers:
  file:
    directory: /etc/traefik/dynamic
    watch: true
```

### 2. 部署动态路由配置

1. 将 `deploy/templates/traefik-external-backend.yaml` 复制到主站 Traefik 的动态配置目录，建议按游戏分文件存放，例如 `/etc/traefik/dynamic/ext-game-demo.yaml`。
2. 修改文件中的占位符：
   - 将路由名、服务名 `ext-game-demo` 改为 `ext-game-<slug>`，并将中间件名 `ext-game-demo-cors` 一并改为 `ext-game-<slug>-cors`（确保在 Traefik File Provider 中全局唯一，避免多文件重名冲突）。
   - 将 ``Host(`demo.srv.games.luty.tech`)`` 替换为 `<slug>.srv.<APP_DOMAIN>`。
   - 将 `accessControlAllowOriginList` 中的 `https://games.luty.tech` 替换为实际主站域名（保留 `"null"`）。
   - 将 `servers[0].url` 替换为外部后端的真实地址（如 `http://10.8.0.12:9001` 或 `http://203.0.113.10:9001`）。

由于 `watch: true` 生效后 Traefik 会热加载配置，**无需重启主站或 Traefik 容器**即可自动申请证书并开始转发 HTTPS 与 WSS 流量。

### 3. 跨机链路安全建议

::: warning 保护明文 HTTP 后端端口
Traefik 到外部游戏服务器之间若走 `http://` 明文转发：
- **优先使用内网隧道**：推荐通过 WireGuard / Tailscale / 内网 VPC 互联，让 `url` 指向内网隧道 IP。
- **收紧安全组 / 防火墙**：若走公网 IP，务必在外部服务器防火墙中只允许**主站 Traefik 节点 IP** 访问该端口，拒绝来自公网任意 IP 的直接请求。
:::

---

## 沙盒 `iframe` 下放行 `Origin: null` 的 HTTP / WS 注意事项

正如 [试玩沙盒与安全边界](/guide/sandbox-and-security) 所述，Games Hub 试玩页加载游戏时显式禁用了 `allow-same-origin`：

```html
<iframe sandbox="allow-scripts allow-pointer-lock allow-forms allow-downloads"></iframe>
```

这使游戏运行在 **Opaque Origin** 中——游戏内发起的所有跨域 HTTP 请求与 WebSocket 握手，浏览器都会在请求头中发送：

```http
Origin: null
```

因此，无论是同机容器还是跨机外部后端，都必须重点注意以下三点：

### 1. HTTP 请求（`fetch` / `XHR`）与预检（`OPTIONS`）

- 浏览器会要求响应头包含 `Access-Control-Allow-Origin: null`（或 `*`），并建议配合 `Vary: Origin`。
- 两份模板内置的 CORS 中间件已配置：
  - `accessControlAllowOriginList: ["null", "https://<APP_DOMAIN>"]`
  - `accessControlAllowMethods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]`
  - `accessControlAllowHeaders: ["Authorization", "Content-Type", "X-Requested-With"]`
- **避免重复输出 CORS 头**：若由 Traefik 统一注入 CORS 头，请关闭游戏后端应用框架自身的 CORS 中间件（或确保只由其中一层返回 `Access-Control-Allow-Origin`），否则浏览器收到多个冲突的 `Access-Control-Allow-Origin` 值时会直接拦截请求。
- **不要依赖 Cookie 鉴权**：沙盒 `iframe` 不会携带主站 `HttpOnly` Cookie，且使用 `Origin: null` 时不应依赖跨站 Cookie。请使用 `Authorization: Bearer <token>` 请求头或 WebSocket 首包消息传递短期玩家凭证。

### 2. WebSocket（`wss://`）握手校验

- Traefik 的 `websecure` 入口会原生透传 `Upgrade: websocket` 与 `Connection: Upgrade`，自动把外部 `wss://` 转为到后端容器/外部服务器的 `ws://`。
- **关键陷阱**：浏览器对 WebSocket 不会发 `OPTIONS` 预检，但**绝大多数 WebSocket 服务端库会在握手阶段校验请求头 `Origin`**！如果游戏后端只允许 `https://<APP_DOMAIN>`、拒绝了 `Origin: null`，Traefik 层即便配好了 CORS 中间件，握手仍会被后端业务代码返回 `403 Forbidden`。
- 请务必在游戏后端的 WebSocket 握手逻辑中显式允许 `"null"`（以及主站域名）：

::: code-group

```go [Go (gorilla/websocket)]
var upgrader = websocket.Upgrader{
    CheckOrigin: func(r *http.Request) bool {
        origin := r.Header.Get("Origin")
        return origin == "null" || origin == "https://games.luty.tech"
    },
}
```

```js [Node.js (ws / Socket.IO)]
const allowedOrigins = new Set(['null', 'https://games.luty.tech']);

// Socket.IO 示例
const io = new Server(httpServer, {
  cors: {
    origin: (origin, callback) => {
      if (!origin || allowedOrigins.has(origin)) {
        callback(null, true);
      } else {
        callback(new Error('Origin not allowed'));
      }
    },
  },
});
```

:::

### 3. 强制使用 `https://` 与 `wss://`

试玩页在生产环境通过 HTTPS 提供服务，游戏内请求后端时必须使用 `https://<slug>.srv.<APP_DOMAIN>` 与 `wss://<slug>.srv.<APP_DOMAIN>`，避免硬编码 `http://` 或 `ws://` 触发浏览器的混合内容拦截。

---

## 接入验证清单

部署完成后，可执行以下命令快速确认转发与 `Origin: null` 放行是否正常：

```bash
# 1. 验证 HTTPS 与 CORS 预检（应返回 200 且包含 Access-Control-Allow-Origin: null）
curl -i -X OPTIONS \
  -H "Origin: null" \
  -H "Access-Control-Request-Method: POST" \
  -H "Access-Control-Request-Headers: Authorization,Content-Type" \
  https://<slug>.srv.<APP_DOMAIN>/health

# 2. 验证带 Origin: null 的 WebSocket 握手是否能正常 Upgrade（101 Switching Protocols）
npx --yes wscat -H "Origin: null" -c wss://<slug>.srv.<APP_DOMAIN>/ws
```
