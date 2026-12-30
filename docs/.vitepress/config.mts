import { defineConfig } from 'vitepress';

export default defineConfig({
  base: '/docs/',
  lang: 'zh-CN',
  title: 'BUPT GAMES HUB 文档',
  titleTemplate: ':title · BUPT GAMES HUB 文档',
  description:
    'BUPT GAMES HUB 官方文档，涵盖作品上传、Game Jam、试玩沙盒、房间联机、MCP 服务与自托管部署。',
  cleanUrls: true,
  appearance: 'dark',

  head: [
    ['link', { rel: 'icon', type: 'image/png', href: '/docs/games-hub-icon.png' }],
    ['link', { rel: 'preconnect', href: 'https://fonts.googleapis.com' }],
    ['link', { rel: 'preconnect', href: 'https://fonts.gstatic.com', crossorigin: '' }],
    [
      'link',
      {
        rel: 'stylesheet',
        href: 'https://fonts.googleapis.com/css2?family=DM+Sans:wght@400;500;700&family=JetBrains+Mono:wght@500;600&family=Space+Grotesk:wght@500;600;700&display=swap',
      },
    ],
  ],

  themeConfig: {
    logo: '/games-hub-icon.png',
    logoLink: { link: '/', target: '_self' },
    siteTitle: 'BUPT GAMES HUB',

    nav: [
      { text: '入门指南', link: '/guide/getting-started', activeMatch: '^/guide/' },
      { text: '游戏联机', link: '/multiplayer/', activeMatch: '^/multiplayer/' },
      { text: 'MCP 接入', link: '/mcp/', activeMatch: '^/mcp/' },
      { text: '接口与部署', link: '/reference/api', activeMatch: '^/reference/' },
      { text: '演进路线图', link: '/roadmap/', activeMatch: '^/roadmap/' },
    ],

    sidebar: [
      {
        text: '创作者指南',
        items: [
          { text: '快速上手', link: '/guide/getting-started' },
          { text: '作品上传与打包规范', link: '/guide/uploading-games' },
          { text: '活动与 Game Jam', link: '/guide/events' },
          { text: '多游戏目录与 Submodule 接入', link: '/guide/catalog-and-submodule' },
          { text: '引擎导出与适配建议', link: '/guide/engines-and-export' },
          { text: '试玩沙盒与安全边界', link: '/guide/sandbox-and-security' },
        ],
      },
      {
        text: '扩展能力',
        items: [
          { text: '云存档、草稿与公开分享', link: '/guide/player-data' },
          { text: '游戏房间联机协议', link: '/multiplayer/' },
          { text: 'MCP 服务接入', link: '/mcp/' },
        ],
      },
      {
        text: '接口与自托管',
        items: [
          { text: 'HTTP API 速查', link: '/reference/api' },
          { text: '本地开发与部署', link: '/reference/deployment' },
          { text: 'GitHub App 服务端配置', link: '/reference/github-app' },
          { text: '游戏后端接入与转发', link: '/guide/game-backend-routing' },
        ],
      },
      {
        text: '社区共建',
        items: [
          { text: '演进路线图与多人 Todolist', link: '/roadmap/' },
        ],
      },
    ],

    socialLinks: [
      { icon: 'github', link: 'https://github.com/BUPT-GMC-4399/games-hub' },
    ],

    search: {
      provider: 'local',
      options: {
        translations: {
          button: {
            buttonText: '搜索文档',
            buttonAriaLabel: '搜索文档',
          },
          modal: {
            displayDetails: '显示详情',
            resetButtonTitle: '清除查询',
            backButtonTitle: '关闭搜索',
            noResultsText: '未找到相关文档',
            footer: {
              selectText: '选择',
              navigateText: '切换',
              closeText: '关闭',
            },
          },
        },
      },
    },

    outline: {
      level: [2, 3],
      label: '本页目录',
    },

    docFooter: {
      prev: '上一篇',
      next: '下一篇',
    },

    sidebarMenuLabel: '文档目录',
    returnToTopLabel: '回到顶部',
    darkModeSwitchLabel: '外观主题',
    lightModeSwitchTitle: '切换到浅色模式',
    darkModeSwitchTitle: '切换到深色模式',

    footer: {
      message: 'BUPT GAMES HUB 文档',
      copyright: 'Rust · Poem · PostgreSQL · React · Vite',
    },
  },
});
