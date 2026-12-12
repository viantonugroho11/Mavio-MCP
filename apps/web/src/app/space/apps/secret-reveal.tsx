"use client";

import type React from "react";
import { useState } from "react";
import { Button, CopyButton } from "@/components/ui";

/** A secret shown once. Masked until asked, copyable either way. It cannot be retrieved again. */
export function SecretReveal({ secret, label = "Client secret" }: { secret: string; label?: string }): React.JSX.Element {
  const [show, setShow] = useState(false);
  return (
    <div className="rounded-lg border border-warning/30 bg-warning-muted/50 p-3">
      <p className="mb-2 text-xs text-warning">{label}. Copy it now: it is shown only this once.</p>
      <div className="flex flex-wrap items-center gap-2">
        <code className="min-w-0 flex-1 break-all rounded border border-rule bg-ground px-2 py-1.5 font-mono text-xs text-ink">
          {show ? secret : "•".repeat(Math.min(secret.length, 40))}
        </code>
        <Button size="sm" onClick={() => setShow((s) => !s)} aria-pressed={show}>
          {show ? "Hide" : "Reveal"}
        </Button>
        <CopyButton text={secret} />
      </div>
    </div>
  );
}
