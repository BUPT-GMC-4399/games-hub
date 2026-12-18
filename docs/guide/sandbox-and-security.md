# 试玩沙盒与安全边界

Games Hub 托管来自社区创作者的任意 HTML/JS/WASM 游戏代码。为了在保障试玩体验的同时保护玩家账号与站点安全，所有作品都运行在严格隔离的浏览器沙盒中。

## 试玩容器策略

试玩页（`/play/<slug>`）通过如下属性加载作品：

```html
<iframe
  src="/play-files/r1-<bundle_id>/<entry_file>"
  sandbox="allow-scripts allow-pointer-lock allow-forms allow-downloads"
  allow="fullscreen; gamepad"
></iframe>
```

核心隔离原则：

- **显式禁用 `allow-same-origin`**：游戏页面处于不透明源（Opaque Origin，即 `window.origin === "null"`）。第三方游戏脚本无法访问主站 DOM，也无法携带用户的会话 Cookie 调用 `/api/*`。
- **允许必要的游玩能力**：开启脚本执行、指针锁定（FPS / 视角控制）、表单输入、文件导出下载、全屏与游戏手柄（Gamepad API）。
- **静态资源跨域头**：`/play-files/*` 响应携带 `Access-Control-Allow-Origin: *`，保证沙盒内的相对资源、`fetch`、ES Modules、WebGL 纹理和 WebAssembly 可以正常加载。

试玩页使用 `play_url` 指向的版本目录。服务器在这个目录的 HTML 响应中插入快捷键与画布截图脚本，保留原始上传文件。主页面只接受当前沙盒发来的指定快捷键消息。打开控制台时，页面通过临时消息端口请求游戏画布截图，图片在本地预览。提交 Bug 报告时才会上传截图。

## 沙盒环境对游戏代码的影响

由于 `sandbox` 未包含 `allow-same-origin`，以下浏览器 API 在沙盒中会受到限制：

| API / 能力 | 沙盒内表现 | 建议做法 |
| :--- | :--- | :--- |
| `localStorage` / `sessionStorage` | 访问会抛出 `SecurityError` | 用 `try / catch` 包裹读写并回退到内存态，避免游戏初始化崩溃 |
| `document.cookie` / `IndexedDB` | 不可用或抛错 | 同上，做好降级处理 |
| `fetch('./data/level1.json')` | 正常工作 | 使用相对路径加载同包内的 JSON、贴图、音频与 WASM |
| ES Modules (`<script type="module">`) | 正常工作 | 配合相对路径与服务端 `ACAO: *` 正常加载 |
| `navigator.mediaDevices.getUserMedia()` | 沙盒无法直接申请麦克风权限 | 使用试玩页提供的[房间语音](/multiplayer/#房间语音)，游戏可控制发言时机和收听音量 |
| `window.parent.postMessage(...)` | 正常工作 | 用于与主站试玩页交换[游戏联机票据](/multiplayer/) |

### 安全的本地存档封装示例

如果你的游戏希望在本地开发时支持 `localStorage`，同时在 Games Hub 沙盒中不报错崩溃，可以使用如下封装：

```js
const memoryStore = new Map();

export function saveProgress(key, value) {
  const serialized = JSON.stringify(value);
  memoryStore.set(key, serialized);
  try {
    window.localStorage.setItem(key, serialized);
  } catch {
    // 沙盒内禁用持久化存储时静默降级到内存态
  }
}

export function loadProgress(key, fallback = null) {
  try {
    const raw = window.localStorage.getItem(key);
    if (raw !== null) return JSON.parse(raw);
  } catch {
    // 回退到内存态
  }
  const cached = memoryStore.get(key);
  return cached !== undefined ? JSON.parse(cached) : fallback;
}
```

## 账号会话与上传安全

- **会话 Cookie 隔离**：会话令牌在数据库中仅存储 SHA-256 摘要，Cookie 固定配置 `HttpOnly; SameSite=Lax; Path=/api`（HTTPS 生产环境自动附加 `Secure`）。
- **上传流式校验**：服务端在接收 multipart 上传时实时限制文件与字段大小，避免内存耗尽。
- **ZIP 解包防护**：严格拦截路径穿越（Zip Slip）、符号链接、文件数量超限与解压膨胀。
