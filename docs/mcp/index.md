# MCP 只读服务接入

Games Hub 内置了公开、只读的 **Model Context Protocol（MCP）** 服务，采用 **Streamable HTTP** 传输协议。你可以将其接入支持 MCP 的桌面端或 CLI AI 客户端，让助手直接检索站内已发布游戏并给出试玩链接。

## 服务端点

| 环境 | MCP URL | 鉴权要求 |
| :--- | :--- | :--- |
| 生产环境（示例） | `https://games.luty.tech/mcp` | 公开只读，无需登录 |
| 本地后端直连 | `http://127.0.0.1:8080/mcp` | 公开只读，无需登录 |

::: warning 安全访问约束
- `/mcp` 端点会**拒绝携带 `Origin` 请求头的浏览器请求**，仅面向原生 MCP 客户端 / 命令行工具开放。
- 服务端通过 `Host` 白名单防御 DNS 重绑定攻击：本地回环地址（`127.0.0.1`、`localhost`、`[::1]`）始终允许；公网部署需设置环境变量 `MCP_ALLOWED_HOST`（生产 Compose 默认已绑定为 `APP_DOMAIN`）。
:::

## 客户端配置示例

在支持 Streamable HTTP 的 MCP 客户端（如 Claude Code、Cursor、VS Code MCP 配置等）中填写远程 MCP 服务器地址即可：

```json
{
  "mcpServers": {
    "games-hub": {
      "type": "streamable-http",
      "url": "https://games.luty.tech/mcp"
    }
  }
}
```

本地调试后端时，将 `url` 替换为 `http://127.0.0.1:8080/mcp`。

## 可用工具列表

所有工具均声明 `read_only_hint = true`，仅查询已发布（`published`）的公开作品，不暴露草稿或用户私密数据。

### `search_games`

按关键词或分类搜索已发布的公开作品。

**输入参数：**

| 参数 | 类型 | 必填 | 说明 |
| :--- | :--- | :--- | :--- |
| `q` | `string` | 否 | 搜索作品标题、简介与作者名 |
| `category` | `string` | 否 | 按分类筛选（如 `arcade`、`puzzle`、`action`、`3d`、`rhythm` 等） |
| `limit` | `integer` | 否 | 单页返回数量，范围 `1`–`60`，默认 `24` |
| `offset` | `integer` | 否 | 分页偏移量，默认 `0` |

**返回结构：**

```json
{
  "items": [
    {
      "slug": "neon-drift",
      "title": "霓虹漂移",
      "summary": "在霓虹赛道上高速闪避障碍并收集能量脉冲。",
      "category": "arcade",
      "tags": ["canvas", "racing"],
      "author_username": "gameshub",
      "play_count": 128,
      "like_count": 24,
      "play_page": "/play/neon-drift"
    }
  ],
  "total": 1
}
```

### `get_game`

根据 `slug` 获取单个已发布作品的完整介绍、作者信息与试玩页路径。

**输入参数：**

| 参数 | 类型 | 必填 | 说明 |
| :--- | :--- | :--- | :--- |
| `slug` | `string` | 是 | 作品唯一标识（通常由 `search_games` 返回） |

**返回结构：**

包含 `PublishedGame` 的全部字段，并附带完整正文 `description` 字段：

```json
{
  "slug": "neon-drift",
  "title": "霓虹漂移",
  "summary": "...",
  "description": "完整的作品玩法说明与操作指南...",
  "category": "arcade",
  "tags": ["canvas", "racing"],
  "author_username": "gameshub",
  "play_count": 128,
  "like_count": 24,
  "play_page": "/play/neon-drift"
}
```

## 拼装完整试玩链接

工具返回的 `play_page` 为相对路径（例如 `/play/neon-drift`）：

- **生产环境**：与 MCP 地址的协议和域名拼接即可，例如 `https://games.luty.tech/play/neon-drift`。
- **本地开发**：若前端运行在 Vite 开发服务器下，请拼接到 Vite 地址 `http://127.0.0.1:5173/play/neon-drift`。
