"use client";

import type React from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import { getMetricsText } from "@/lib/api";
import { useAsync } from "@/lib/use-async";
import { Badge, Button, Empty, ErrorNote, Loading, PageHeader, Panel, SearchInput } from "@/components/ui";

interface Sample {
  name: string;
  labels: string;
  value: number;
}
interface Family {
  name: string;
  type: string;
  help: string;
  samples: Sample[];
}

/** Minimal Prometheus text-format parser: HELP, TYPE and sample lines. */
function parse(text: string): Family[] {
  const fams = new Map<string, Family>();
  const fam = (name: string): Family => {
    let f = fams.get(name);
    if (!f) {
      f = { name, type: "untyped", help: "", samples: [] };
      fams.set(name, f);
    }
    return f;
  };
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    const meta = /^# (HELP|TYPE) (\S+) (.*)$/.exec(line);
    if (meta) {
      const f = fam(meta[2]!);
      if (meta[1] === "HELP") f.help = meta[3]!;
      else f.type = meta[3]!;
      continue;
    }
    if (line.startsWith("#")) continue;
    const m = /^([a-zA-Z_:][\w:]*)(\{[^}]*\})?\s+(\S+)/.exec(line);
    if (!m) continue;
    const name = m[1]!;
    const base = [...fams.keys()].find((k) => name === k || name === `${k}_bucket` || name === `${k}_sum` || name === `${k}_count`) ?? name;
    fam(base).samples.push({ name, labels: m[2] ?? "", value: Number(m[3]) });
  }
  return [...fams.values()].filter((f) => f.samples.length > 0);
}

function fmt(n: number): string {
  if (!Number.isFinite(n)) return String(n);
  if (Math.abs(n) >= 1e6) return n.toExponential(3);
  return Number.isInteger(n) ? n.toLocaleString() : n.toLocaleString(undefined, { maximumFractionDigits: 4 });
}

const REFRESH_MS = 10_000;

export default function MetricsPage(): React.JSX.Element {
  const { data, error, loading, reload } = useAsync(() => getMetricsText(), []);
  const [q, setQ] = useState("");
  const [auto, setAuto] = useState(false);
  const [showBuckets, setShowBuckets] = useState(false);
  const prev = useRef<Map<string, number>>(new Map());
  const [deltas, setDeltas] = useState<Map<string, number>>(new Map());
  const [scrapedAt, setScrapedAt] = useState<Date | null>(null);

  const families = useMemo(() => (data ? parse(data) : []), [data]);

  // Change since the previous scrape, so counters show movement without a time-series store.
  useEffect(() => {
    if (!data) return;
    const now = new Map<string, number>();
    const d = new Map<string, number>();
    for (const f of families)
      for (const s of f.samples) {
        const k = s.name + s.labels;
        now.set(k, s.value);
        const p = prev.current.get(k);
        if (p !== undefined && p !== s.value) d.set(k, s.value - p);
      }
    prev.current = now;
    setDeltas(d);
    setScrapedAt(new Date());
  }, [data, families]);

  useEffect(() => {
    if (!auto) return;
    const t = setInterval(() => void reload(), REFRESH_MS);
    return () => clearInterval(t);
  }, [auto, reload]);

  const needle = q.trim().toLowerCase();
  const shown = families.filter((f) => !needle || `${f.name} ${f.help}`.toLowerCase().includes(needle));
  const mavio = shown.filter((f) => f.name.startsWith("mavio"));
  const other = shown.filter((f) => !f.name.startsWith("mavio"));

  return (
    <div>
      <PageHeader
        title="Metrics"
        description="Current values from the server's Prometheus endpoint. For history and alerting, scrape /metrics into Prometheus."
        actions={
          <>
            <label className="flex items-center gap-2 text-sm text-muted">
              <input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} />
              Refresh every 10s
            </label>
            <Button onClick={() => void reload()} loading={loading && !!data}>
              Refresh
            </Button>
          </>
        }
      />

      {error && <ErrorNote onRetry={() => void reload()}>{error}</ErrorNote>}
      {loading && !data && <Loading label="Scraping /metrics" />}

      {data && (
        <>
          <div className="mb-4 flex flex-wrap items-center gap-3">
            <SearchInput label="Search metrics" value={q} onChange={setQ} placeholder="Search metric name or help" className="w-full sm:w-80" />
            <label className="flex items-center gap-2 text-sm text-muted">
              <input type="checkbox" checked={showBuckets} onChange={(e) => setShowBuckets(e.target.checked)} />
              Show histogram buckets
            </label>
            <span className="tabular ml-auto text-xs text-muted">
              {families.length} families{scrapedAt && ` · scraped ${scrapedAt.toLocaleTimeString()}`}
            </span>
          </div>
          {shown.length === 0 ? (
            <Empty title="No metrics match" />
          ) : (
            <div className="space-y-6">
              {mavio.length > 0 && <FamilyGroup title="Mavio" families={mavio} deltas={deltas} showBuckets={showBuckets} />}
              {other.length > 0 && <FamilyGroup title="Runtime" families={other} deltas={deltas} showBuckets={showBuckets} />}
            </div>
          )}
        </>
      )}
    </div>
  );
}

function FamilyGroup({
  title,
  families,
  deltas,
  showBuckets,
}: {
  title: string;
  families: Family[];
  deltas: Map<string, number>;
  showBuckets: boolean;
}): React.JSX.Element {
  return (
    <section>
      <h2 className="mb-2.5 text-sm font-semibold">
        {title} <span className="tabular font-mono text-xs font-normal text-subtle">{families.length}</span>
      </h2>
      <div className="grid gap-3 lg:grid-cols-2">
        {families.map((f) => {
          const samples = f.samples.filter((s) => showBuckets || !s.name.endsWith("_bucket"));
          return (
            <Panel key={f.name} className="min-w-0">
              <div className="border-b border-rule px-4 py-2.5">
                <div className="flex items-center justify-between gap-2">
                  <code className="truncate font-mono text-[0.8125rem] text-ink">{f.name}</code>
                  <Badge>{f.type}</Badge>
                </div>
                {f.help && <p className="mt-0.5 text-xs text-muted">{f.help}</p>}
              </div>
              <ul className="max-h-60 divide-y divide-rule overflow-y-auto scrollbar-thin">
                {samples.slice(0, 50).map((s) => {
                  const d = deltas.get(s.name + s.labels);
                  return (
                    <li key={s.name + s.labels} className="flex items-baseline justify-between gap-3 px-4 py-1.5 font-mono text-xs">
                      <span className="min-w-0 break-all text-muted">
                        {s.name !== f.name && <span className="text-subtle">{s.name.slice(f.name.length)} </span>}
                        {s.labels || "(no labels)"}
                      </span>
                      <span className="tabular shrink-0 text-right text-ink">
                        {fmt(s.value)}
                        {d !== undefined && <span className={`ml-2 ${d > 0 ? "text-accent" : "text-warning"}`}>{d > 0 ? "+" : ""}{fmt(d)}</span>}
                      </span>
                    </li>
                  );
                })}
                {samples.length > 50 && <li className="px-4 py-1.5 text-xs text-subtle">{samples.length - 50} more series not shown</li>}
              </ul>
            </Panel>
          );
        })}
      </div>
    </section>
  );
}
