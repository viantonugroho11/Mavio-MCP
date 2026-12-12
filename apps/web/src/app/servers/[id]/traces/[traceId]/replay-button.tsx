"use client";

import type React from "react";
import { useState } from "react";
import { replayTrace } from "@/lib/api";
import { describeError } from "@/lib/use-async";
import { Button, CodeBlock, Dialog } from "@/components/ui";

/** Re-sends the recorded client request and shows what came back. */
export function ReplayButton({ traceId }: { traceId: string }): React.JSX.Element {
  const [state, setState] = useState<"idle" | "loading" | "done" | "error">("idle");
  const [result, setResult] = useState<unknown>(null);

  async function handleReplay(): Promise<void> {
    setState("loading");
    try {
      const res = await replayTrace(traceId);
      setResult(res.result);
      setState("done");
    } catch (err) {
      setResult(describeError(err));
      setState("error");
    }
  }

  return (
    <>
      <Button variant="primary" onClick={() => void handleReplay()} loading={state === "loading"}>
        Replay call
      </Button>
      <Dialog
        open={state === "done" || state === "error"}
        onClose={() => setState("idle")}
        title={state === "error" ? "Replay failed" : "Replay result"}
        footer={<Button onClick={() => setState("idle")}>Close</Button>}
      >
        {state === "error" ? (
          <p className="text-danger">{String(result)}</p>
        ) : (
          <>
            <p className="mb-3 text-muted">The recorded client request was sent again through Mavio.</p>
            <CodeBlock value={result} title="Result" maxHeight="max-h-80" />
          </>
        )}
      </Dialog>
    </>
  );
}
