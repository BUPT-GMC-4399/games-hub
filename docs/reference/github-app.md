# GitHub App 服务端配置

Games Hub 从组织公开仓库读取作者提交的静态游戏。GitHub 上安装应用后，还需在服务器放置两份文件。**推送版本标签不会传送密钥。**

## 配置位置

| 要查的内容 | 位置 |
| --- | --- |
| App ID、生成和撤销私钥 | [组织 GitHub Apps](https://github.com/organizations/BUPT-GMC-4399/settings/apps) → BUPT-GMC-Games-Hub-Sync → General → App ID / Private keys |
| Webhook 地址和密钥 | 应用的 General → Webhook，地址为 `https://games.luty.tech/api/github/org-webhook`，格式为 JSON |
| 事件与权限 | 应用的 Permissions & events。Push 事件、Contents 只读、Administration 读写、Metadata 只读 |
| 推送送达情况 | 应用的 Advanced → Recent Deliveries，查看响应状态和投递时间 |
| 安装 ID 和授权仓库 | [组织安装列表](https://github.com/organizations/BUPT-GMC-4399/settings/installations) → 应用 → Configure。地址末尾数字为安装 ID，Only select repositories 可限定仓库 |
| 容器中的配置 | `/data/github-app.json` 和 `/data/github-app.pem`，均在应用启动时读取 |
| 宿主机中的配置 | 默认 Compose 把 `./data` 挂载为 `/data`。绝对路径以下方命令为准。直接运行时用 `DATA_DIR`，默认是进程工作目录下的 `./data` |
| 源码位置 | `backend/src/github_games/org/client.rs` 读取文件并换取短期安装令牌，`backend/src/github_games/org/sync.rs` 校验推送签名并排队同步 |

`DATA_DIR/upload-limits.json` 只控制[上传容量](/reference/deployment#上传容量)。Compose 的 `.env` 中 `GITHUB_GAMES_TOKEN` 用于[私有仓库自动发布](/reference/deployment#自动创建作品仓库)，后台的 OAuth 设置用于账号登录。请勿把 App 私钥填入这两个位置。

## 找到生产数据目录

使用有 Docker 管理权限的账号，先按镜像和端口确定当前生产容器。默认端口是 `127.0.0.1:48300`。

```bash
docker ps --filter label=com.docker.compose.service=app --format '{{.ID}}  {{.Image}}  {{.Ports}}'
CID='替换为上面确定的 Games Hub 应用容器 ID'
docker inspect -f '{{index .Config.Labels "com.docker.compose.project.working_dir"}}' "$CID"
docker inspect -f '{{.Config.User}}' "$CID"
DATA="$(docker inspect -f '{{range .Mounts}}{{if eq .Destination "/data"}}{{.Source}}{{end}}{{end}}' "$CID")"
printf 'DATA_DIR=%s\n' "$DATA"
```

确认输出是已有数据卷的绝对路径，里面有 `games/` 和 `covers/`。仓库中的 `deploy/compose.server.yaml` 使用 `1000:1000` 运行应用。如果实际 UID/GID 不同，下面的属主参数要相应更改。部署流程中的 `~/games-hub/` 是上传发布包的暂存目录，不能据此推断数据卷位置。

## 放置配置并重启

在服务器执行 `install -d -m 700 "$HOME/games-hub-app-inbox"`。用受保护的通道将收到的 `github-app.json` 和 `github-app.pem` 原样传到该目录，保留 PEM 的头尾和换行。JSON 格式见[示例](/reference/deployment#组织仓库与-github-app)。两个 ID 都是数字，Webhook Secret 必须与 GitHub 端一致，至少 32 字节。

以下命令仅用于首次安装。在设置了 `CID` 和 `DATA` 的同一终端执行。已有同名文件时会停止，先核对应用身份并成对备份旧文件后再做轮换。

```bash
(
  set -eu
  INBOX="$HOME/games-hub-app-inbox"
  test -n "$CID"
  test -n "$DATA"
  case "$DATA" in /*) ;; *) echo "请先确认数据目录"; exit 1 ;; esac
  test "$DATA" != /
  sudo test -d "$DATA/games"
  sudo test -d "$DATA/covers"
  test -s "$INBOX/github-app.json"
  test -s "$INBOX/github-app.pem"
  sudo test ! -e "$DATA/github-app.json"
  sudo test ! -e "$DATA/github-app.pem"
  sudo install -o 1000 -g 1000 -m 600 "$INBOX/github-app.pem" "$DATA/github-app.pem"
  sudo install -o 1000 -g 1000 -m 600 "$INBOX/github-app.json" "$DATA/github-app.json"
  sudo stat -c '%U:%G %a %n' "$DATA/github-app.json" "$DATA/github-app.pem"
  docker restart "$CID"
)
```

重启会短暂断开现有连接，宜在低峰操作。确认正常后清理临时传输副本，并限制数据卷备份的访问权限。

## 验收

等待容器恢复后执行以下命令。测试请求不含真实密钥，也不会触发同步。

```bash
curl -fsS http://127.0.0.1:48300/api/health
curl -sS -o /dev/null -w '%{http_code}\n' -H 'Content-Type: application/json' \
  -H 'X-GitHub-Event: push' --data '{}' https://games.luty.tech/api/github/org-webhook
```

- 健康检查应返回 `status=ok`，同时核对版本和提交号。未签名请求返回 403 表明已启用签名校验。返回 404 时检查版本、代理路由、数据卷位置和 JSON 是否存在。
- 在 GitHub 的 Recent Deliveries 重发一次有效投递，应返回 202。202 表示收到事件，拉取结果请在作品编辑页核对。
- 已有公开仓库可由管理员在用户管理中关联作者。先确认作者拥有对应仓库的写入权限。在作者看板保存草稿，选择 HTML 并导入发布，再修改默认分支中的这个文件。核对提交号、试玩内容、原作品链接和回滚版本。
- 若应用无法启动，检查配置格式、文件权限和日志。必要时将两份文件移至受限备份目录，再重启应用，恢复未配置 App 的模式。

## 轮换与撤销

先在 GitHub 生成新私钥，安全替换服务端 PEM，重启并验证后再撤销旧密钥。若更换 Webhook Secret，同步更新 JSON，重启后重发有效通知。重新安装后核对安装 ID 与仓库范围。不要把密钥放进 Git、镜像、发布包、聊天记录、公开文档、Issues 或 PR。
