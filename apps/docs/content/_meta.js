export default {
  index: {
    type: 'page',
    title: 'Home',
    display: 'hidden',
    theme: { layout: 'full', navbar: true, sidebar: false, toc: false, breadcrumb: false, pagination: false, timestamp: false }
  },
  'getting-started': { type: 'page', title: 'Docs' },
  concepts: 'Concepts',
  guides: 'Guides',
  security: 'Auth & Security',
  reference: 'Reference',
  deployment: 'Deployment',
  '---': { type: 'separator', title: 'More' },
  changelog: 'Changelog',
  faq: 'FAQ',
  github_link: {
    title: 'GitHub ↗',
    href: 'https://github.com/viantonugroho11/Mavio-MCP'
  }
}
