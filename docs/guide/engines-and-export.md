# 引擎导出与适配建议

不同前端框架与游戏引擎在构建 Web 产物时默认配置各有差异。以下清单能帮你避开最常见的白屏、资源 404 与输入失焦问题。

## Vite / React / TypeScript / Three.js / Phaser

使用 Vite 打包的游戏工程，默认 `base` 为 `'/'`，直接压缩上传会导致资源路径指向站点根目录。

在 `vite.config.ts` 中将 `base` 设置为 `'./'`：

```ts
import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
});
```

执行 `npm run build` 后，直接将生成的 `dist/` 目录压缩为 `.zip` 上传即可。

## Godot（HTML5 / Web 导出）

1. 在 Godot 导出预设中选择 **Web**，入口文件名保持为 `index.html`。
2. **避免依赖 `SharedArrayBuffer`**：如果项目不是强依赖多线程，建议在 Godot 4 中关闭 `Thread Support`（多线程需要主站下发 COOP/COEP 响应头，容易与跨域资源或外部脚本冲突）。
3. 导出完成后，将 `.html`、`.js`、`.wasm`、`.pck` 等同目录文件一起打成 `.zip` 上传，注意总解压体积不超过 `120 MiB`。

## Unity WebGL

1. 在 **Build Settings → WebGL → Player Settings → Publishing Settings** 中：
   - **Compression Format**：推荐设为 **Disabled**（或启用 **Decompression Fallback**）。由于静态文件服务器默认直接按原始文件分发，未开启 Decompression Fallback 的 `.br` / `.gz` 压缩产物可能因缺少对应的 `Content-Encoding` 响应头而无法加载。
2. 导出目录中保留 `index.html`、`Build/` 与 `TemplateData/`，将整个导出目录打包为 `.zip`。
3. 留意 `Build/` 内 `.data` 与 `.wasm` 的总解压体积，确保在 `120 MiB` 限制以内。

## 画布、输入与音频最佳实践

### 响应式画布与全屏

玩家按 <kbd>F11</kbd> 或点击「全屏游玩」让游戏铺满窗口。请保留 <kbd>F11</kbd> 及 <kbd>Shift</kbd> + <kbd>&#96;</kbd> 两个快捷键。游戏可以用 <kbd>Esc</kbd> 打开菜单，若游戏自行调用 `requestFullscreen()`，浏览器仍可能用 Esc 退出原生全屏。建议监听 `resize` 事件动态更新 Canvas 尺寸。

```js
function fitCanvas(canvas) {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = Math.floor(window.innerWidth * dpr);
  canvas.height = Math.floor(window.innerHeight * dpr);
}
window.addEventListener('resize', () => fitCanvas(canvas));
```

### 音频自动播放解锁

浏览器默认阻止未经用户交互的音频播放。请在首次 `pointerdown` 或 `keydown` 事件中创建或恢复 `AudioContext`：

```js
window.addEventListener(
  'pointerdown',
  () => {
    if (audioCtx.state === 'suspended') audioCtx.resume();
  },
  { once: true },
);
```

### 方向键与空格滚动拦截

当玩家在 iframe 内按方向键或空格键操作角色时，调用 `e.preventDefault()` 可以避免触发外层页面意外滚动：

```js
window.addEventListener('keydown', (e) => {
  if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(e.code)) {
    e.preventDefault();
  }
});
```
