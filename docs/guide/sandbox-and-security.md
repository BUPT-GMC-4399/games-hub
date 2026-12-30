# 试玩沙盒与安全边界

Games Hub 托管来自社区创作者的任意 HTML/JS/WASM 游戏代码。为了在保障试玩体验的同时保护玩家账号与站点安全，所有作品都运行在严格隔离的浏览器沙盒中。

## 试玩容器策略

试玩页（`/play/<slug>`）通过如下属性加载作品：

```html
<iframe
  src="/play-files/r5-<bundle_id>/<entry_file>"
  sandbox="allow-scripts allow-pointer-lock allow-forms allow-downloads"
  allow="fullscreen; gamepad"
></iframe>
```

核心隔离原则：

- **显式禁用 `allow-same-origin`**：游戏页面处于不透明源（Opaque Origin，即 `window.origin === "null"`）。第三方游戏脚本无法访问主站 DOM，也无法携带用户的会话 Cookie 调用 `/api/*`。
- **允许必要的游玩能力**：开启脚本执行、指针锁定（FPS / 视角控制）、表单输入、文件导出下载、全屏与游戏手柄（Gamepad API）。
- **静态资源跨域头**：`/play-files/*` 响应携带 `Access-Control-Allow-Origin: *`，保证沙盒内的相对资源、`fetch`、ES Modules、WebGL 纹理和 WebAssembly 可以正常加载。

试玩页使用 `play_url` 指向的版本目录。服务器在这个目录的 HTML 响应中插入试玩脚本，保留原始上传文件。主页面只接受当前沙盒发来的指定消息。

支持 Bug 报告的作品在打开控制台时，由游戏沙盒在本地合成画布和 HTML 画面，通过临时消息端口返回 PNG 预览。复杂页面可能只保留主画布，跨域素材可能缺失。提交 Bug 报告时才会上传截图。AI-Slop 作品仅接收文字建议，控制台不会请求截图。

## 重复试玩时复用分包

浏览器可能为每次打开的沙盒分配独立缓存。自 r5 起，作品可以用 `fetch('parts/start.bin', { cache: 'force-cache' })` 读取当前版本下的静态分包。主页面核对当前试玩窗口和服务端返回的作品版本后，以无凭据请求读取资源，将响应流传回游戏。下载进度和 `AbortSignal` 仍可用。使用 `cache: 'reload'` 可重新获取该资源。

主页面只处理当前版本目录内的简单 GET 请求。文件类型限于 `.bin`、`.wasm`、`.pck` 和 `.data`，路径段使用英文字母、数字、下划线、连字符和非开头的点。请使用字符串路径，选项仅传 `cache` 和可选的 `signal`。返回的是重建的流式响应，依赖原始响应 URL 或完整响应头时请使用普通 fetch。

浏览器按版本地址管理 HTTP 缓存。更新游戏包会启用新地址。缓存被清理、空间不足或使用隐私窗口时，可能需要重新下载。浏览器不支持流传输时会回退到游戏自己的请求。同步 XHR、带参数的地址、外站请求和玩家数据接口不经过此机制。

## 第一人称视角、快捷键防护与运行日志

游戏聚焦期间，试玩脚本会在冒泡阶段拦截常见浏览器快捷键（如 `Ctrl+W/A/S/D/R/F/P/Tab`、`Alt+←/→`、`F5` 等），同时不阻止事件传递给游戏监听，也不影响文本框输入和开发者工具。点击「全屏游玩」进入原生全屏时，支持 Keyboard Lock API 的浏览器（如 Chrome、Edge）会进一步锁定 `Ctrl+W` 等浏览器保留快捷键，防止蹲下前进误关标签页；窗口模式下若焦点仍在游戏内，误触关页会弹出离开确认提示。

游戏调用无参数的 `requestPointerLock()` 时，试玩脚本优先申请原始鼠标输入，浏览器不支持时回退到普通锁定。游戏显式传递的选项保持原样。锁定期间，脚本会过滤刚锁定或调整窗口后的异常大位移，以及连续移动中的突变和反向回跳。关闭控制台后，按游戏提示点击画面或继续按钮重新锁定鼠标。

作者在「我的看板 → 管理作品 → 运行日志」可以查看该作品最近 20 条试玩事件，点击「刷新」获取新记录。每条记录包含服务器接收时间、级别和包体标识。运行日志覆盖启动、鼠标锁定与释放、位移跳变、资源加载失败、脚本异常、未处理的 Promise 拒绝以及 `console.warn`、`console.error` 调用。浏览器提供定位信息时会附上异常类型、文件名和行列号。

平台只收集指定类型的事件，省略控制台原文、堆栈、URL 参数、玩家身份和实际鼠标坐标。相同事件在两秒内合并。日志来自游戏客户端，可能因浏览器限制或网络中断而缺失，只适合排查故障。

## 沙盒环境对游戏代码的影响

由于 `sandbox` 未包含 `allow-same-origin`，以下浏览器 API 在沙盒中会受到限制：

| API / 能力 | 沙盒内表现 | 建议做法 |
| :--- | :--- | :--- |
| `localStorage` / `sessionStorage` | 访问会抛出 `SecurityError` | 通过[玩家数据 SDK](/guide/player-data)使用本机草稿或个人云存档，存储不可用时保留内存中的编辑内容 |
| `document.cookie` / `IndexedDB` | 不可用或抛错 | 同上，做好降级处理 |
| `fetch('./data/level1.json')` | 正常工作 | 使用相对路径加载同包内的 JSON、贴图、音频与 WASM |
| ES Modules (`<script type="module">`) | 正常工作 | 配合相对路径与服务端 `ACAO: *` 正常加载 |
| `navigator.mediaDevices.getUserMedia()` | 沙盒无法直接申请麦克风权限 | 实时通话用[房间语音](/multiplayer/#房间语音)，需要音频文件时可请求[单次录音](/multiplayer/#单次录音) |
| `window.parent.postMessage(...)` | 正常工作 | 用独立消息端口向试玩页申请[联机票据](/multiplayer/)或请求录音界面 |

### 麦克风与录音隐私

麦克风由试玩页管理。房间语音只允许游戏控制发言时机和收听音量，游戏无法读取实时音轨。单次录音需要玩家主动点击，在试玩页确认开始，停止后可试听、重录或取消。只有玩家点击「交给作品」，试玩页才通过本次请求的消息端口把录音文件交给游戏。

录音功能本身不会上传文件。作品收到文件后可以自行处理。若要把录音发给其他玩家或保存到服务器，请在请求前说明用途、接收范围与保存时间，提供无需录音也能继续的选项。详见[单次录音协议与示例](/multiplayer/#单次录音)。

### 草稿和公开分享

试玩页按游戏与当前账号隔离[本机草稿](/guide/player-data#本机草稿与最近对局)，只接受当前游戏窗口通过一次性消息端口提交的请求。玩家主动公开或下架时，试玩页会显示游戏名、类型和标题并要求确认。游戏应在请求前预览实际内容，明确说明公开范围。勿把账号信息、房间凭证或未经同意的原声写入公开内容。对局结束时登记参局编号无需提交回放本身。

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
