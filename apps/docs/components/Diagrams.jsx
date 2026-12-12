const P = 'hsl(265 90% 55%)'
const line = { stroke: 'currentColor', strokeOpacity: 0.45, strokeWidth: 1.5, fill: 'none' }
const box = { stroke: 'currentColor', strokeOpacity: 0.4, strokeWidth: 1.5, fill: 'rgba(127,127,127,0.08)', rx: 10 }
const t = { fill: 'currentColor', fontSize: 14, fontFamily: 'ui-sans-serif, system-ui, sans-serif' }
const small = { ...t, fontSize: 11.5, opacity: 0.7 }

function Arrow({ id }) {
  return (
    <marker id={id} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
      <path d="M0 0L10 5L0 10z" fill="currentColor" fillOpacity="0.6" />
    </marker>
  )
}

export function ArchitectureDiagram() {
  const src = ['OpenAPI', 'SQL / NoSQL', 'GraphQL', 'MCP servers']
  const core = ['Registry', 'Router', 'RBAC', 'Audit & traces']
  const out = ['AI clients (MCP)', 'Apps (Mavio Space)', 'Console']
  return (
    <svg viewBox="0 0 860 400" role="img" aria-label="Mavio architecture" style={{ width: '100%', height: 'auto', margin: '1.5rem 0' }}>
      <defs><Arrow id="a1" /></defs>
      <text x="20" y="24" style={{ ...small, fontWeight: 700 }}>BACKENDS YOU IMPORT</text>
      {src.map((s, i) => (
        <g key={s}>
          <rect x="20" y={40 + i * 70} width="170" height="52" {...box} />
          <text x="105" y={72 + i * 70} textAnchor="middle" style={t}>{s}</text>
          <path d={`M190 ${66 + i * 70} L300 200`} {...line} markerEnd="url(#a1)" />
        </g>
      ))}
      <rect x="300" y="40" width="260" height="290" rx="14" fill="none" stroke={P} strokeWidth="2" />
      <text x="430" y="68" textAnchor="middle" style={{ ...t, fontWeight: 700, fill: P }}>Mavio gateway</text>
      {core.map((c, i) => (
        <g key={c}>
          <rect x="325" y={84 + i * 48} width="210" height="38" {...box} />
          <text x="430" y={108 + i * 48} textAnchor="middle" style={t}>{c}</text>
        </g>
      ))}
      <text x="430" y="300" textAnchor="middle" style={small}>Postgres · Redis · built-in tools</text>
      <text x="670" y="24" style={{ ...small, fontWeight: 700 }}>WHO CALLS IT</text>
      {out.map((o, i) => (
        <g key={o}>
          <path d={`M560 200 L670 ${76 + i * 80}`} {...line} markerEnd="url(#a1)" />
          <rect x="670" y={50 + i * 80} width="170" height="52" {...box} />
          <text x="755" y={82 + i * 80} textAnchor="middle" style={t}>{o}</text>
        </g>
      ))}
      <text x="755" y="300" textAnchor="middle" style={small}>/mcp · /space/v1 · web</text>
      <text x="430" y="368" textAnchor="middle" style={small}>Every call: authenticate → RBAC check → route → upstream → audit</text>
    </svg>
  )
}

export function BuiltinDiagram() {
  const items = [
    ['http_fetch · time', 'Utilities'],
    ['file_* · mavio_files_*', 'Files root'],
    ['mavio_browser_*', 'Read web pages'],
    ['mavio_deploy_artifact', '→ /j/<name>/'],
    ['mavio_deploy_site', '→ /s/<name>/']
  ]
  return (
    <svg viewBox="0 0 860 330" role="img" aria-label="Built-in tools" style={{ width: '100%', height: 'auto', margin: '1.5rem 0' }}>
      <defs><Arrow id="a2" /></defs>
      <rect x="20" y="115" width="170" height="80" {...box} />
      <text x="105" y="150" textAnchor="middle" style={t}>Agent</text>
      <text x="105" y="172" textAnchor="middle" style={small}>MCP client</text>
      <path d="M190 155 L290 155" {...line} markerEnd="url(#a2)" />
      <rect x="290" y="95" width="170" height="120" rx="14" fill="none" stroke={P} strokeWidth="2" />
      <text x="375" y="135" textAnchor="middle" style={{ ...t, fontWeight: 700, fill: P }}>Router</text>
      <text x="375" y="158" textAnchor="middle" style={small}>RBAC · limits</text>
      <text x="375" y="176" textAnchor="middle" style={small}>audit</text>
      {items.map(([a, b], i) => (
        <g key={a}>
          <path d={`M460 155 L540 ${40 + i * 58}`} {...line} markerEnd="url(#a2)" />
          <rect x="540" y={16 + i * 58} width="300" height="48" {...box} />
          <text x="556" y={38 + i * 58} style={{ ...t, fontSize: 13, fontFamily: 'ui-monospace, monospace' }}>{a}</text>
          <text x="556" y={55 + i * 58} style={small}>{b}</text>
        </g>
      ))}
    </svg>
  )
}

export function SpaceFlowDiagram() {
  const cols = [['User', 90], ['Your app', 290], ['Mavio Space', 500], ['Tools', 740]]
  const steps = [
    [90, 290, 'open app / sign in'],
    [290, 500, 'GET /space/oauth/authorize (PKCE)'],
    [500, 90, 'consent screen'],
    [90, 500, 'approve scopes'],
    [500, 290, 'code → POST /oauth/token → mst_…'],
    [290, 500, 'POST /space/v1/tools/{name}:invoke'],
    [500, 740, 'RBAC ∧ grant ∧ ceiling → router'],
    [740, 290, 'result (audited)']
  ]
  return (
    <svg viewBox="0 0 860 470" role="img" aria-label="Mavio Space OAuth flow" style={{ width: '100%', height: 'auto', margin: '1.5rem 0' }}>
      <defs><Arrow id="a3" /></defs>
      {cols.map(([n, x]) => (
        <g key={n}>
          <rect x={x - 65} y="8" width="130" height="34" {...box} />
          <text x={x} y="30" textAnchor="middle" style={t}>{n}</text>
          <path d={`M${x} 42 L${x} 460`} {...line} strokeDasharray="4 5" />
        </g>
      ))}
      {steps.map(([a, b, label], i) => {
        const y = 80 + i * 48
        return (
          <g key={label}>
            <path d={`M${a} ${y} L${b} ${y}`} {...line} stroke={i === 7 || i === 4 || i === 2 ? 'currentColor' : P} strokeOpacity="0.8" markerEnd="url(#a3)" />
            <text x={(a + b) / 2} y={y - 7} textAnchor="middle" style={small}>{label}</text>
          </g>
        )
      })}
    </svg>
  )
}
