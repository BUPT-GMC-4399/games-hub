# `.agents/` 通用 Agent 目录

本目录采用跨工具通用约定（兼容 Antigravity、Codex、Cursor、OpenCode 等），用于沉淀团队共享的 Skill 与项目级提示词。

```text
.agents/
├── rules/     # 项目级提示词与细粒度规范（*.md，全局总入口见根目录 AGENTS.md）
└── skills/    # 按需触发的专项技能（每个技能一个 <skill-name>/SKILL.md，可选 references/）
```

## 已内置 Skill

| Skill | 用途 | 外部依赖 |
|---|---|---|
| `rust-best-practices` | Rust 惯用法、错误处理、异步与 Clippy 规范 | 无 |
| `rust-review` | Rust PR / Diff 代码评审 | 无 |
| `ponytail` | 最小完整改动，控制代码膨胀 | 无 |
| `ui-ux-pro-max` | UI/UX 设计系统、布局、配色与 React/Tailwind 指南 | 本机 Python 3 |
| `observability-and-instrumentation` | 日志、指标、追踪与排障埋点规范 | 无 |
| `grilling` | 方案压测与关键设计追问 | 无 |
| `create-readme` | 规范编写/更新 README | 无 |
| `dev-browser` | 浏览器自动化测试与截图验证 | `dev-browser` CLI |
| `gitnexus-exploring` / `debugging` / `impact-analysis` / `refactoring` | 代码图谱探索、排查、影响分析与安全重构 | `gitnexus` 工具 |

## 新增 Skill 约定

1. 新建 `.agents/skills/<skill-name>/SKILL.md`，顶部包含 YAML frontmatter：
   ```markdown
   ---
   name: <skill-name>
   description: 一句话说明用途与触发条件。
   ---
   ```
2. 正文保留核心规则、步骤路由与验收清单；长参考表拆到同级 `references/*.md` 按需加载。
3. 提交前确保不包含真实凭据、私有服务器密码、个人本地绝对路径或 `__pycache__` 等缓存产物。
