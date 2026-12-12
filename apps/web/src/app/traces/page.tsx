"use client";

import type React from "react";
import { Suspense } from "react";
import { TraceList } from "@/components/trace-list";
import { Loading, PageHeader } from "@/components/ui";

export default function AllTracesPage(): React.JSX.Element {
  return (
    <div>
      <PageHeader
        title="Traces"
        description="Recorded tool calls across all servers: each hop, its timing, and where a failure happened."
      />
      <Suspense fallback={<Loading label="Loading traces" />}>
        <TraceList />
      </Suspense>
    </div>
  );
}
