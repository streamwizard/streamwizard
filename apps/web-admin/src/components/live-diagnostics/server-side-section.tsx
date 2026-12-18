"use client";

import { useState, useTransition } from "react";
import { ChevronDown } from "lucide-react";
import { Button } from "@repo/ui/components/ui/button";
import { Spinner } from "@repo/ui/components/ui/spinner";
import { getServerSideAction } from "@/actions/live-diagnostics/server-side";
import { IngestCharts, ObsOutputCharts } from "@/components/live-diagnostics/server-side-charts";
import { EventList, LogLines, ObsLogList, SessionList } from "@/components/live-diagnostics/server-side-lists";
import type { ServerSideData } from "@/lib/live-diagnostics/server-side";
import { formatDateTimeShort } from "@/lib/discord/tickets/tickets";
import { cn } from "@/lib/utils";

// "Server side" of one bundle (SWIRL-498): what our servers stored about the
// bundle's user around the time it covers. Loaded only when staff open it.

const COULD_NOT_LOAD = "Couldn't load this part.";

function Part({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="space-y-2">
      <h4 className="text-sm font-semibold">{title}</h4>
      {children}
    </section>
  );
}

const Note = ({ children }: { children: React.ReactNode }) => <p className="text-sm text-muted-foreground">{children}</p>;

function ServerSideView({ diagnosticsRef, data }: { diagnosticsRef: string; data: ServerSideData }) {
  const iso = (ms: number) => formatDateTimeShort(new Date(ms).toISOString());
  return (
    <div className="space-y-5">
      <Note>
        From {iso(data.range.fromMs)} to {iso(data.range.toMs)}
        {data.range.capped ? ": the newest 12 hours of what the bundle covers." : ", with 10 minutes on each side."}
      </Note>
      {data.range.clamped && (
        <Note>The phone&apos;s file times fall outside the week before it sent this bundle (a wrong clock?), so the range is kept to that week.</Note>
      )}

      <Part title="Live sessions">{data.sessions ? <SessionList sessions={data.sessions} /> : <Note>{COULD_NOT_LOAD}</Note>}</Part>

      <Part title="Ingest">
        {data.ingest ? (
          <div className="grid gap-4 lg:grid-cols-2">
            <IngestCharts rows={data.ingest} />
          </div>
        ) : (
          <Note>{COULD_NOT_LOAD}</Note>
        )}
      </Part>

      <Part title="Cloud OBS">
        {data.obsOutput ? (
          <div className="grid gap-4 lg:grid-cols-2">
            <ObsOutputCharts rows={data.obsOutput} />
          </div>
        ) : (
          <Note>{COULD_NOT_LOAD}</Note>
        )}
      </Part>

      <Part title="Events">
        {data.failedEventSources.length > 0 && <Note>Couldn&apos;t load: {data.failedEventSources.join(", ")}.</Note>}
        <EventList events={data.events} />
      </Part>

      <Part title="OBS logs">
        {data.obsLogs === null ? (
          <Note>Couldn&apos;t reach the Cloud OBS node.</Note>
        ) : data.obsLogs === "no_instance" ? (
          <Note>This user has no Cloud OBS.</Note>
        ) : (
          <ObsLogList diagnosticsRef={diagnosticsRef} files={data.obsLogs} />
        )}
      </Part>

      <Part title="Server logs">
        {data.logs === "not_configured" ? (
          <Note>Logs not configured.</Note>
        ) : data.logs === null ? (
          <Note>{COULD_NOT_LOAD}</Note>
        ) : (
          <LogLines diagnosticsRef={diagnosticsRef} lines={data.logs} />
        )}
      </Part>
    </div>
  );
}

export function ServerSideSection({ diagnosticsRef }: { diagnosticsRef: string }) {
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<ServerSideData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const load = () =>
    startTransition(async () => {
      setError(null);
      const result = await getServerSideAction(diagnosticsRef);
      if (result.data) setData(result.data);
      else setError(result.error ?? "Couldn't load the server side. Try again.");
    });

  const toggle = () => {
    if (!open && !data && !pending) load();
    setOpen((value) => !value);
  };

  return (
    <div className="space-y-3">
      <Button type="button" variant="outline" className="h-11 w-full justify-between md:h-9" aria-expanded={open} onClick={toggle}>
        {open ? "Hide server side" : "Show server side"}
        <ChevronDown className={cn("size-4 transition-transform", open && "rotate-180")} aria-hidden />
      </Button>
      {open && (
        <div className="rounded-md border p-3">
          {pending ? (
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              <Spinner /> Loading what the servers stored
            </div>
          ) : error ? (
            <div className="flex flex-wrap items-center gap-2">
              <Note>{error}</Note>
              <Button variant="secondary" size="sm" onClick={load}>
                Try again
              </Button>
            </div>
          ) : (
            data && <ServerSideView diagnosticsRef={diagnosticsRef} data={data} />
          )}
        </div>
      )}
    </div>
  );
}
