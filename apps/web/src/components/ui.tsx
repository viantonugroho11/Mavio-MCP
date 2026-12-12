"use client";

import type React from "react";
import Link from "next/link";
import {
  useEffect,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type ReactNode,
} from "react";

/* ------------------------------------------------------------------ layout */

export function PageHeader({
  title,
  description,
  actions,
  meta,
}: {
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  meta?: ReactNode;
}): React.JSX.Element {
  return (
    <header className="flex flex-wrap items-start justify-between gap-4 pb-5">
      <div className="min-w-0">
        <h1 className="text-xl font-semibold tracking-tight text-ink">{title}</h1>
        {meta && <div className="mt-1 text-sm text-muted">{meta}</div>}
        {description && <p className="mt-1 max-w-prose text-sm text-muted">{description}</p>}
      </div>
      {actions && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
    </header>
  );
}

export function Section({
  title,
  count,
  actions,
  children,
  className = "",
}: {
  title: ReactNode;
  count?: number;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
}): React.JSX.Element {
  return (
    <section className={className}>
      <div className="mb-2.5 flex items-center justify-between gap-3">
        <h2 className="flex items-center gap-2 text-sm font-semibold text-ink">
          {title}
          {count !== undefined && <span className="tabular font-mono text-xs font-normal text-subtle">{count}</span>}
        </h2>
        {actions}
      </div>
      {children}
    </section>
  );
}

export function Panel({ children, className = "" }: { children: ReactNode; className?: string }): React.JSX.Element {
  return <div className={`rounded-lg border border-rule bg-panel ${className}`}>{children}</div>;
}

/* ----------------------------------------------------------------- buttons */

type Variant = "primary" | "secondary" | "ghost" | "danger";
type Size = "sm" | "md";

const VARIANT: Record<Variant, string> = {
  primary: "bg-accent text-accent-ink hover:bg-accent-hover font-semibold",
  secondary: "border border-rule-strong bg-raised text-ink hover:border-subtle",
  ghost: "text-muted hover:bg-panel-hover hover:text-ink",
  danger: "border border-danger/40 text-danger hover:bg-danger-muted",
};
const SIZE: Record<Size, string> = {
  sm: "h-7 px-2.5 text-xs gap-1.5",
  md: "h-8 px-3 text-sm gap-2",
};

export function buttonClass(variant: Variant = "secondary", size: Size = "md"): string {
  return `inline-flex items-center justify-center rounded font-medium whitespace-nowrap transition-colors disabled:pointer-events-none disabled:opacity-40 ${VARIANT[variant]} ${SIZE[size]}`;
}

export function Button({
  variant = "secondary",
  size = "md",
  loading,
  className = "",
  children,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; size?: Size; loading?: boolean }): React.JSX.Element {
  return (
    <button
      type="button"
      {...rest}
      disabled={rest.disabled || loading}
      className={`${buttonClass(variant, size)} ${className}`}
    >
      {loading && <Spinner />}
      {children}
    </button>
  );
}

export function ButtonLink({
  href,
  variant = "secondary",
  size = "md",
  children,
}: {
  href: string;
  variant?: Variant;
  size?: Size;
  children: ReactNode;
}): React.JSX.Element {
  return (
    <Link href={href} className={buttonClass(variant, size)}>
      {children}
    </Link>
  );
}

export function Spinner({ className = "h-3.5 w-3.5" }: { className?: string }): React.JSX.Element {
  return (
    <svg className={`animate-spin ${className}`} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <circle cx="12" cy="12" r="9" stroke="currentColor" strokeOpacity="0.25" strokeWidth="3" />
      <path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
    </svg>
  );
}

/* ------------------------------------------------------------------ status */

export type Tone = "neutral" | "accent" | "success" | "warning" | "danger";

const TONE: Record<Tone, string> = {
  neutral: "border-rule-strong text-muted",
  accent: "border-accent/40 text-accent",
  success: "border-success/40 text-success",
  warning: "border-warning/40 text-warning",
  danger: "border-danger/40 text-danger",
};

export function Badge({ tone = "neutral", children, mono }: { tone?: Tone; children: ReactNode; mono?: boolean }): React.JSX.Element {
  return (
    <span
      className={`inline-flex items-center gap-1 rounded border px-1.5 py-px text-2xs font-medium ${mono ? "font-mono" : ""} ${TONE[tone]}`}
    >
      {children}
    </span>
  );
}

const SERVER_STATUS: Record<string, { lamp: string; label: string; tone: Tone }> = {
  healthy: { lamp: "lamp-on", label: "Healthy", tone: "success" },
  degraded: { lamp: "lamp-warn", label: "Degraded", tone: "warning" },
  down: { lamp: "lamp-off", label: "Down", tone: "danger" },
  unknown: { lamp: "lamp-idle", label: "Not checked", tone: "neutral" },
};

export function serverStatus(status: string | undefined): { lamp: string; label: string; tone: Tone } {
  return SERVER_STATUS[status ?? "unknown"] ?? SERVER_STATUS.unknown!;
}

export function StatusDot({
  status,
  label,
  connection,
}: {
  status?: string;
  label?: boolean;
  /** Per-user-credential servers: "not_connected" overrides the health label. */
  connection?: "not_connected" | "connected";
}): React.JSX.Element {
  const base = serverStatus(status);
  const s =
    connection === "not_connected"
      ? { ...base, label: "Not connected" }
      : connection === "connected" && (!status || status === "unknown")
        ? { ...base, label: "Connected" }
        : base;
  return (
    <span className="inline-flex items-center gap-2 text-sm text-ink">
      <span className={`lamp ${s.lamp}`} aria-hidden="true" />
      {label === false ? <span className="sr-only">{s.label}</span> : s.label}
    </span>
  );
}

/* ------------------------------------------------------------------ states */

export function Loading({ label = "Loading" }: { label?: string }): React.JSX.Element {
  return (
    <div role="status" className="flex items-center gap-2 py-10 text-sm text-muted">
      <Spinner /> {label}…
    </div>
  );
}

export function ErrorNote({ children, onRetry }: { children: ReactNode; onRetry?: () => void }): React.JSX.Element {
  return (
    <div
      role="alert"
      className="flex flex-wrap items-start justify-between gap-3 rounded-lg border border-danger/30 bg-danger-muted px-4 py-3 text-sm text-danger"
    >
      <div className="min-w-0 break-words">{children}</div>
      {onRetry && (
        <Button size="sm" variant="secondary" onClick={onRetry}>
          Retry
        </Button>
      )}
    </div>
  );
}

export function Notice({ tone = "success", children }: { tone?: "success" | "warning"; children: ReactNode }): React.JSX.Element {
  const cls =
    tone === "success"
      ? "border-success/30 bg-success-muted text-success"
      : "border-warning/30 bg-warning-muted text-warning";
  return (
    <div role="status" className={`rounded-lg border px-4 py-3 text-sm ${cls}`}>
      {children}
    </div>
  );
}

export function Empty({
  title,
  children,
  action,
}: {
  title: string;
  children?: ReactNode;
  action?: ReactNode;
}): React.JSX.Element {
  return (
    <div className="rounded-lg border border-dashed border-rule-strong px-6 py-10 text-center">
      <p className="text-sm font-medium text-ink">{title}</p>
      {children && <div className="mx-auto mt-1 max-w-md text-sm text-muted">{children}</div>}
      {action && <div className="mt-4 flex justify-center">{action}</div>}
    </div>
  );
}

/* ------------------------------------------------------------------ tables */

export function Table({ children, className = "" }: { children: ReactNode; className?: string }): React.JSX.Element {
  return (
    <div className={`overflow-x-auto rounded-lg border border-rule bg-panel scrollbar-thin ${className}`}>
      <table className="w-full text-left text-sm">{children}</table>
    </div>
  );
}

export function Th({
  children,
  className = "",
  sort,
  onSort,
}: {
  children?: ReactNode;
  className?: string;
  sort?: "asc" | "desc" | null;
  onSort?: () => void;
}): React.JSX.Element {
  const aria = sort === "asc" ? "ascending" : sort === "desc" ? "descending" : undefined;
  return (
    <th
      scope="col"
      aria-sort={onSort ? (aria ?? "none") : undefined}
      className={`border-b border-rule bg-rail px-3 py-2 text-xs font-medium text-muted ${className}`}
    >
      {onSort ? (
        <button type="button" onClick={onSort} className="inline-flex items-center gap-1 hover:text-ink">
          {children}
          <span aria-hidden="true" className={sort ? "text-ink" : "text-subtle"}>
            {sort === "desc" ? "↓" : sort === "asc" ? "↑" : "↕"}
          </span>
        </button>
      ) : (
        children
      )}
    </th>
  );
}

export function Td({ children, className = "" }: { children?: ReactNode; className?: string }): React.JSX.Element {
  return <td className={`border-b border-rule px-3 py-2.5 align-middle ${className}`}>{children}</td>;
}

/* ------------------------------------------------------------------- forms */

export function Field({
  label,
  hint,
  error,
  children,
  className = "",
}: {
  label: string;
  hint?: ReactNode;
  error?: string | null;
  children: ReactNode;
  className?: string;
}): React.JSX.Element {
  return (
    <label className={`block ${className}`}>
      <span className="mb-1.5 block text-xs font-medium text-muted">{label}</span>
      {children}
      {error ? (
        <span className="mt-1 block text-xs text-danger">{error}</span>
      ) : (
        hint && <span className="mt-1 block text-xs text-subtle">{hint}</span>
      )}
    </label>
  );
}

export function SearchInput({
  value,
  onChange,
  placeholder,
  className = "",
  label,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder: string;
  className?: string;
  label: string;
}): React.JSX.Element {
  return (
    <div className={`relative ${className}`}>
      <svg
        aria-hidden="true"
        className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-subtle"
        width="14"
        height="14"
        viewBox="0 0 16 16"
        fill="none"
      >
        <circle cx="7" cy="7" r="4.5" stroke="currentColor" strokeWidth="1.5" />
        <path d="M10.5 10.5L14 14" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
      </svg>
      <input
        type="search"
        aria-label={label}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        className="field h-8 py-0 pl-8"
      />
    </div>
  );
}

/** Segmented filter: one value from a small set. */
export function Segmented<T extends string>({
  value,
  onChange,
  options,
  label,
}: {
  value: T;
  onChange: (v: T) => void;
  options: Array<{ value: T; label: string; count?: number }>;
  label: string;
}): React.JSX.Element {
  return (
    <div role="radiogroup" aria-label={label} className="inline-flex max-w-full overflow-x-auto rounded border border-rule bg-ground p-0.5 scrollbar-thin">
      {options.map((o) => {
        const on = o.value === value;
        return (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={on}
            onClick={() => onChange(o.value)}
            className={`flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[3px] px-2.5 text-xs transition-colors ${
              on ? "bg-raised text-ink" : "text-muted hover:text-ink"
            }`}
          >
            {o.label}
            {o.count !== undefined && <span className="tabular font-mono text-2xs text-subtle">{o.count}</span>}
          </button>
        );
      })}
    </div>
  );
}

/* -------------------------------------------------------------------- tabs */

export function Tabs<T extends string>({
  value,
  onChange,
  tabs,
  label,
}: {
  value: T;
  onChange: (v: T) => void;
  tabs: Array<{ value: T; label: string; count?: number }>;
  label: string;
}): React.JSX.Element {
  const refs = useRef<Array<HTMLButtonElement | null>>([]);
  const move = (i: number): void => {
    const n = (i + tabs.length) % tabs.length;
    onChange(tabs[n]!.value);
    refs.current[n]?.focus();
  };
  return (
    <div role="tablist" aria-label={label} className="flex gap-1 overflow-x-auto border-b border-rule scrollbar-thin">
      {tabs.map((t, i) => {
        const on = t.value === value;
        return (
          <button
            key={t.value}
            ref={(el) => {
              refs.current[i] = el;
            }}
            type="button"
            role="tab"
            id={`tab-${t.value}`}
            aria-selected={on}
            aria-controls={`panel-${t.value}`}
            tabIndex={on ? 0 : -1}
            onClick={() => onChange(t.value)}
            onKeyDown={(e) => {
              if (e.key === "ArrowRight") move(i + 1);
              if (e.key === "ArrowLeft") move(i - 1);
            }}
            className={`-mb-px flex items-center gap-1.5 whitespace-nowrap border-b-2 px-3 py-2 text-sm transition-colors ${
              on ? "border-accent text-ink" : "border-transparent text-muted hover:text-ink"
            }`}
          >
            {t.label}
            {t.count !== undefined && <span className="tabular font-mono text-2xs text-subtle">{t.count}</span>}
          </button>
        );
      })}
    </div>
  );
}

/* ------------------------------------------------------------------ dialog */

/** Native <dialog>: focus trap, Escape and inert background come from the browser. */
export function Dialog({
  open,
  onClose,
  title,
  children,
  footer,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
  footer?: ReactNode;
}): React.JSX.Element {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog
      ref={ref}
      onClose={onClose}
      onClick={(e) => {
        if (e.target === ref.current) onClose();
      }}
      aria-labelledby="dialog-title"
      className="m-auto w-[min(32rem,calc(100vw-2rem))] rounded-lg border border-rule bg-panel p-0 text-ink shadow-pop"
    >
      {open && (
        <div>
          <div className="flex items-center justify-between border-b border-rule px-5 py-3">
            <h2 id="dialog-title" className="text-sm font-semibold">
              {title}
            </h2>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close"
              className="rounded p-1 text-muted hover:bg-panel-hover hover:text-ink"
            >
              <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
                <path d="M3 3l8 8M11 3l-8 8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
              </svg>
            </button>
          </div>
          <div className="px-5 py-4 text-sm">{children}</div>
          {footer && <div className="flex justify-end gap-2 border-t border-rule px-5 py-3">{footer}</div>}
        </div>
      )}
    </dialog>
  );
}

/** Confirmation for destructive or hard-to-undo actions. */
export function ConfirmDialog({
  open,
  title,
  body,
  confirmLabel,
  danger,
  busy,
  onConfirm,
  onClose,
}: {
  open: boolean;
  title: string;
  body: ReactNode;
  confirmLabel: string;
  danger?: boolean;
  busy?: boolean;
  onConfirm: () => void;
  onClose: () => void;
}): React.JSX.Element {
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={title}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant={danger ? "danger" : "primary"} loading={busy} onClick={onConfirm}>
            {confirmLabel}
          </Button>
        </>
      }
    >
      <div className="text-muted">{body}</div>
    </Dialog>
  );
}

/* -------------------------------------------------------------------- code */

export function CopyButton({ text, label = "Copy" }: { text: string; label?: string }): React.JSX.Element {
  const [done, setDone] = useState(false);
  return (
    <Button
      size="sm"
      variant="ghost"
      onClick={() => {
        void navigator.clipboard.writeText(text).then(() => {
          setDone(true);
          setTimeout(() => setDone(false), 1500);
        });
      }}
    >
      {done ? "Copied" : label}
    </Button>
  );
}

export function CodeBlock({
  value,
  title,
  maxHeight = "max-h-96",
  tone,
}: {
  value: unknown;
  title?: ReactNode;
  maxHeight?: string;
  tone?: "danger";
}): React.JSX.Element {
  const text = typeof value === "string" ? value : JSON.stringify(value, null, 2) ?? "undefined";
  return (
    <div className={`overflow-hidden rounded-lg border bg-ground ${tone === "danger" ? "border-danger/50" : "border-rule"}`}>
      <div className="flex items-center justify-between gap-2 border-b border-rule bg-rail px-3 py-1">
        <span className={`text-xs ${tone === "danger" ? "text-danger" : "text-muted"}`}>{title}</span>
        <CopyButton text={text} />
      </div>
      <pre className={`overflow-auto p-3 font-mono text-xs leading-relaxed text-ink scrollbar-thin ${maxHeight}`}>{text}</pre>
    </div>
  );
}

/** Key/value list for metadata. */
export function Meta({ items }: { items: Array<[string, ReactNode] | null | false> }): React.JSX.Element {
  return (
    <dl className="grid grid-cols-1 gap-x-6 gap-y-3 sm:grid-cols-2 lg:grid-cols-3">
      {items.filter(Boolean).map((it) => {
        const [k, val] = it as [string, ReactNode];
        return (
          <div key={k} className="min-w-0">
            <dt className="text-xs text-muted">{k}</dt>
            <dd className="mt-0.5 break-words text-sm text-ink">{val}</dd>
          </div>
        );
      })}
    </dl>
  );
}

/** Small stat row: numbers come from real API data only. */
export function Stat({ label, value, sub, href }: { label: string; value: ReactNode; sub?: ReactNode; href?: string }): React.JSX.Element {
  const body = (
    <>
      <p className="text-xs text-muted">{label}</p>
      <p className="tabular mt-1 text-2xl font-semibold tracking-tight text-ink">{value}</p>
      {sub && <p className="mt-0.5 text-xs text-muted">{sub}</p>}
    </>
  );
  return href ? (
    <Link href={href} className="block px-4 py-3 transition-colors hover:bg-panel-hover">
      {body}
    </Link>
  ) : (
    <div className="px-4 py-3">{body}</div>
  );
}
