# `.agents/` 通用 Agent 目录

`rules/` 存放项目规则，入口见 [AGENTS.md](../AGENTS.md)。

## 发布 Skill

`.agents/skills` 指向 [games-hub-skills](https://github.com/BUPT-GMC-4399/games-hub-skills)。Skill 内容在该仓库维护，主仓库固定子模块的提交。通用 Skill 可按所用 Agent 的方式安装。

使用发布 Skill 时，在克隆后的仓库或新建的工作树根目录运行：

```sh
git submodule update --init -- .agents/skills
```

初始化后，入口位于 `.agents/skills/skills/games-hub-publish/SKILL.md`。

如果旧工作区在 `.agents/skills/` 下还有本地文件或目录链接，先将这些本地内容移出该目录，再初始化子模块。
