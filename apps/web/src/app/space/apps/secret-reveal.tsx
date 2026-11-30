"use client";

import { useState } from "react";

/** Shows a client secret once, with copy. It cannot be retrieved again. */
export function SecretReveal({ secret }: { secret: string }): JSX.Element {
  const [copied, setCopied] = useState(false);
  return (
    <div>
      <p className="text-xs text-muted mb-1">Client secret — copy it now. You won’t be able to see it again.</p>
      <div className="flex items-center gap-2">
        <code className="font-mono text-xs bg-ground border border-rule rounded px-2 py-1 break-all">{secret}</code>
        <button
          type="button"
          onClick={() => {
            void navigator.clipboard.writeText(secret).then(() => setCopied(true));
          }}
          className="border border-rule px-2 py-1 rounded text-xs text-ink hover:border-ink/30 shrink-0"
        >
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
    </div>
  );
}
