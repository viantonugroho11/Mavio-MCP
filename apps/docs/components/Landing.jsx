'use client'

import { useState } from 'react'

const base = process.env.NEXT_PUBLIC_DOCS_BASE_PATH || ''
const GH = 'https://github.com/viantonugroho11/Mavio-MCP'

const features = [
  ['Import anything', 'OpenAPI, Postgres/MySQL, GraphQL, NoSQL and existing MCP servers become namespaced tools.'],
  ['One endpoint', 'Streamable HTTP, SSE and WebSocket on /mcp. Every backend appears as serverId.toolName.'],
  ['Who may call what', 'API keys, OIDC, SAML headers, mTLS and 4-scope RBAC (workspace, project, server, tool).'],
  ['Per-user upstream auth', 'Encrypted OAuth vault injects each user’s own token into upstream calls.'],
  ['See every call', 'Audit log, trace timeline with replay, Prometheus metrics and OpenTelemetry.'],
  ['Mavio Space', 'Plain apps call the same tools over REST with OAuth 2.1 + PKCE consent.']
]

const installs = {
  npm: 'npm i -g mavio-mcp && mavio up',
  curl: 'curl -fsSL https://raw.githubusercontent.com/viantonugroho11/Mavio-MCP/main/install.sh | sh',
  docker: 'docker pull ghcr.io/viantonugroho11/mavio-server:latest'
}

function Copy({ text }) {
  const [done, setDone] = useState(false)
  return (
    <button
      className="mv-copy"
      onClick={() => {
        navigator.clipboard?.writeText(text)
        setDone(true)
        setTimeout(() => setDone(false), 1500)
      }}
    >
      {done ? 'Copied' : 'Copy'}
    </button>
  )
}

export default function Landing() {
  const [tab, setTab] = useState('npm')
  return (
    <div className="mv-landing">
      <section className="mv-hero">
        <h1>
          One endpoint.
          <br />
          Every tool your agent needs.
        </h1>
        <p>
          Mavio is a self-hosted <b>MCP gateway</b>. Import OpenAPI, SQL, GraphQL or existing MCP
          servers, and Mavio republishes them as namespaced MCP tools behind one authenticated
          endpoint, with RBAC and a full audit trail.
        </p>

        <div className="mv-tabs">
          {Object.keys(installs).map((k) => (
            <button key={k} className={k === tab ? 'on' : ''} onClick={() => setTab(k)}>
              {k}
            </button>
          ))}
        </div>
        <div className="mv-install">
          <code>{installs[tab]}</code>
          <Copy text={installs[tab]} />
        </div>

        <div className="mv-cta">
          <a className="primary" href={`${base}/getting-started/quick-start/`}>Get started</a>
          <a href={`${base}/getting-started/overview/`}>What is Mavio?</a>
          <a href={`${base}/deployment/production/`}>Deploy</a>
          <a href={GH}>GitHub</a>
        </div>
      </section>

      <section className="mv-flow">
        <pre>{`  OpenAPI ─┐
  SQL     ─┤                              ┌─▶ AI clients   POST/GET /mcp · SSE · WebSocket
  GraphQL ─┼─▶  Mavio (registry · router ─┤
  MCP     ─┘        RBAC · audit · traces) └─▶ Plain apps   REST /space/v1 (OAuth 2.1)`}</pre>
      </section>

      <section className="mv-grid">
        {features.map(([t, d]) => (
          <div key={t} className="mv-card">
            <h3>{t}</h3>
            <p>{d}</p>
          </div>
        ))}
      </section>

      <section className="mv-steps">
        <h2>Running in three commands</h2>
        <pre>{`mavio up                    # console :3000, MCP :4000/mcp
mavio import openapi --id petstore --url https://petstore3.swagger.io/api/v3/openapi.json
mavio import approve petstore`}</pre>
        <p>
          Then point any MCP client at <code>http://localhost:4000/mcp</code>. Going to production?
          See <a href={`${base}/deployment/production/`}>Docker, Helm and Kubernetes</a>.
        </p>
      </section>
    </div>
  )
}
