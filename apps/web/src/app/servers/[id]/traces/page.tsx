"use client";

import type React from "react";
import { Suspense } from "react";
import { useParams } from "next/navigation";
import { TraceList } from "@/components/trace-list";
import { ButtonLink, Loading, PageHeader } from "@/components/ui";

export default function ServerTracesPage(): React.JSX.Element {
  const { id } = useParams<{ id: string }>();
  return (
    <div>
      <PageHeader
        title="Traces"
        meta={<span className="font-mono">{id}</span>}
        actions={
          <>
            <ButtonLink href={`/servers/${encodeURIComponent(id)}`}>Server</ButtonLink>
            <ButtonLink href={`/servers/${encodeURIComponent(id)}/history`}>Capability history</ButtonLink>
          </>
        }
      />
      <Suspense fallback={<Loading label="Loading traces" />}>
        <TraceList serverId={id} />
      </Suspense>
    </div>
  );
}
