import nextra from 'nextra'

const withNextra = nextra({
  latex: false,
  defaultShowCopyCode: true,
  search: { codeblocks: false }
})

// GitHub Pages serves the site under /<repo>/. The Pages workflow sets
// DOCS_BASE_PATH=/Mavio-MCP; Vercel and local dev leave it empty.
const basePath = process.env.DOCS_BASE_PATH || ''

export default withNextra({
  reactStrictMode: true,
  output: 'export',
  trailingSlash: true,
  basePath,
  images: { unoptimized: true },
  env: { NEXT_PUBLIC_DOCS_BASE_PATH: basePath }
})
