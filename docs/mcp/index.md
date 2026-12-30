# MCP 服务接入

Games Hub 使用 **Streamable HTTP** 提供 MCP 服务。匿名客户端可以检索已发布作品和获取试玩链接。配置个人 MCP 令牌后，客户端还可以上传和编辑令牌所属账号的作品，包括草稿。

## 服务端点

| 环境 | MCP URL |
| :--- | :--- |
| 生产环境（示例） | `https://games.luty.tech/mcp` |
| 本地后端直连 | `http://127.0.0.1:8080/mcp` |

::: warning 安全访问约束
- `/mcp` 端点会**拒绝携带 `Origin` 请求头的浏览器请求**，仅面向原生 MCP 客户端 / 命令行工具开放。
- 服务端通过 `Host` 白名单防御 DNS 重绑定攻击：本地回环地址（`127.0.0.1`、`localhost`、`[::1]`）始终允许；公网部署需设置环境变量 `MCP_ALLOWED_HOST`（生产 Compose 默认已绑定为 `APP_DOMAIN`）。
:::

## 客户端配置示例

登录站点，进入「个人配置」的「MCP 令牌」区域。生成一个令牌并复制到客户端的 `Authorization` 请求头。完整令牌只在创建时展示，有效期 90 天，可在同一页面撤销。

```json
{
  "mcpServers": {
    "games-hub": {
      "type": "streamable-http",
      "url": "https://games.luty.tech/mcp",
      "headers": {
        "Authorization": "Bearer <你的 MCP 令牌>"
      }
    }
  }
}
```

匿名访问可省略 `headers`。无效、过期或撤销的令牌会收到 HTTP `401`。本地调试时，将 `url` 替换为 `http://127.0.0.1:8080/mcp`。

## 公开工具

公开工具只查询已发布作品。

### `search_games`

按关键词或分类搜索已发布的表空间作品。省略分类或传 `all` 时，结果及总数排除 AI-Slop。查询 AI 生成的游戏原型时，传入 `{"category":"AI-Slop"}`。

**输入参数：**

| 参数 | 类型 | 必填 | 说明 |
| :--- | :--- | :--- | :--- |
| `q` | `string` | 否 | 搜索作品标题、简介与作者名 |
| `category` | `string` | 否 | 按[作品分类](/reference/api#作品分类与可见性)筛选，如 `arcade`、`puzzle` 或 `AI-Slop` |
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

## 个人作品工具

| 工具 | 参数 | 用途 |
| :--- | :--- | :--- |
| `list_my_games` | 无 | 列出自己的草稿和已发布作品，返回作品 UUID、分类和空间标签 |
| `get_my_game` | `game_id` | 查询自己作品的标题、介绍、包体类型和当前发布状态 |
| `upload_game` | `title` 及下表中的可选字段 | 新建作品。默认保存为草稿 |
| `update_my_game` | `game_id`、`changes` | 修改传入的字段，可以替换包体、更新封面和变更发布状态 |

`upload_game` 直接接收作品字段。`update_my_game` 在 `changes` 对象中接收相同字段，省略的字段保留原值。

站点启用[自动发布 GitHub Release](/guide/uploading-games#自动发布-github-release)后，已绑定 GitHub 的作者通过 MCP 发布或更新表空间作品时，后台也会将游戏包同步到组织私有仓库。仅组织成员可下载这些 Release 附件。

| 字段 | 用途 |
| :--- | :--- |
| `title`、`slug`、`summary`、`description`、`tags` | 设置作品信息，`tags` 为逗号分隔的字符串，最多填写 3 个标签 |
| `category` | 默认 `arcade`。设为 `AI-Slop` 时，作品在[独立页面](/guide/uploading-games#作品分类)展示，仅接收文字建议 |
| `html` 或 `zip_base64` | 上传单 HTML 源码或标准 Base64 编码的 ZIP，二选一，原文件最大 16 MiB |
| `cover` 或 `remove_cover` | `cover` 传入 `filename` 和标准 Base64 编码的 `content_base64`。封面无单独大小上限，编码后计入请求体。用 `remove_cover: true` 移除封面 |
| `status` | `draft` 或 `published`。发布时作品必须有可运行的包体 |

例如，给已有作品替换包体并发布时，调用 `update_my_game` 并传入以下参数。

```json
{
  "game_id": "00000000-0000-0000-0000-000000000001",
  "changes": {
    "html": "<!doctype html><title>示例游戏</title><p>游戏入口</p>",
    "status": "published"
  }
}
```

### 上传较大的文件

实际生效的限制见 `GET /api/upload-limits`。默认 MCP JSON 请求体最大 32 MiB，HTML 或 ZIP 原文件最大 16 MiB。超出任一限制时，可用相同令牌调用 HTTP `multipart/form-data` 接口。该接口默认对 HTML、ZIP 原文件和封面不设单文件大小上限，仍执行[站内 ZIP 解压校验](/guide/uploading-games#体积与数量上限)。

```bash
# 新建草稿并上传
curl https://games.luty.tech/api/games \
  -H "Authorization: Bearer $GAMES_HUB_MCP_TOKEN" \
  -F 'title=示例作品' -F 'status=draft' -F 'game_file=@dist.zip'

# 替换已有作品包体
curl -X PATCH "https://games.luty.tech/api/my-games/$GAME_ID" \
  -H "Authorization: Bearer $GAMES_HUB_MCP_TOKEN" \
  -F 'game_file=@dist.zip'
```

## 拼装完整页面链接

工具返回的 `manage_page` 和 `play_page` 都是相对路径。草稿的 `play_page` 为 `null`。

- **生产环境**：与 MCP 地址的协议和域名拼接即可，例如 `https://games.luty.tech/play/neon-drift`。
- **本地开发**：若前端运行在 Vite 开发服务器下，请拼接到 Vite 地址 `http://127.0.0.1:5173/play/neon-drift`。
