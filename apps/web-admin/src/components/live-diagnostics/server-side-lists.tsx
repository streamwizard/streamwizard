"use client";

import { useState, useTransition } from "react";
import { Download } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@repo/ui/components/ui/badge";
import { Button } from "@repo/ui/components/ui/button";
import { downloadObsLogAction, viewObsLogAction } from "@/actions/live-diagnostics/server-side";
import { TextPanel, ViewableRow, ViewButton } from "@/components/live-diagnostics/text-view";
import type { LogLine } from "@/lib/live-diagnostics/loki";
import type { ObsLogFile } from "@/lib/live-diagnostics/obs-logs";
import type { ServerEvent } from "@/lib/live-diagnostics/server-events";
import type { ServerSessionRow } from "@/lib/live-diagnostics/server-side";
import { formatDateTimeShort } from "@/lib/discord/tickets/tickets";
import { formatBytes } from "@/lib/users/users";

// The lists of the "Server side" section. Every text here was redacted on the
// server; downloads are built from that same text.

const clock = (ms: number) => new Date(ms).toLocaleTimeString("en-GB");

/** Saves `text` as a file in the browser. */
export function saveText(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: "text/plain;charset=utf-8" }));
  const a = Object.assign(document.createElement("a"), { href: url, download: name });
  a.click();
  URL.revokeObjectURL(url);
}

export function SessionList({ sessions }: { sessions: ServerSessionRow[] }) {
  if (sessions.length === 0) return <p className="text-sm text-muted-foreground">No live sessions in this range.</p>;
  return (
    <ul className="divide-y rounded-md border text-sm">
      {sessions.map((s) => (
        <li key={s.id} className="space-y-0.5 px-3 py-2">
          <span className="block font-mono text-xs break-all">{s.id}</span>
          <span className="block text-muted-foreground">
            {s.keyLabel ?? "Unknown key"}, started {formatDateTimeShort(s.createdAt)}
            {s.endedAt ? `, ${s.endKind} ${formatDateTimeShort(s.endedAt)}` : ", still open"}
            {s.latencyMs != null && `, delay ${s.latencyMs} ms`}
          </span>
          {s.nodeId && <span className="block font-mono text-xs text-muted-foreground break-all">node {s.nodeId}</span>}
        </li>
      ))}
    </ul>
  );
}

const KIND_LABELS: Record<ServerEvent["kind"], string> = {
  session: "Session",
  connection: "Ingest",
  feed: "Feed",
  switch: "Switch",
  obs: "Cloud OBS",
  api: "API",
};

export function EventList({ events }: { events: ServerEvent[] }) {
  if (events.length === 0) return <p className="text-sm text-muted-foreground">No events in this range.</p>;
  return (
    <ul className="max-h-96 divide-y overflow-y-auto rounded-md border text-sm">
      {events.map((e, i) => (
        <li key={i} className="flex flex-wrap items-baseline gap-x-3 gap-y-1 px-3 py-1.5">
          <span className="font-mono text-xs text-muted-foreground">{clock(e.timeMs)}</span>
          <Badge variant={e.problem ? "destructive" : "secondary"}>
            {KIND_LABELS[e.kind]}
            {e.problem && ": problem"}
          </Badge>
          <span>{e.title}</span>
          {e.detail && <span className="text-muted-foreground break-all">{e.detail}</span>}
        </li>
      ))}
    </ul>
  );
}

function ObsLogButton({ diagnosticsRef, file }: { diagnosticsRef: string; file: ObsLogFile }) {
  const [pending, startTransition] = useTransition();
  const download = () =>
    startTransition(async () => {
      const { data, error } = await downloadObsLogAction({ ref: diagnosticsRef, name: file.name });
      if (data === null) {
        toast.error(error ?? "Couldn't get that log. Try again.");
        return;
      }
      saveText(`${diagnosticsRef} obs ${file.name}`, data);
    });
  return (
    <Button variant="outline" size="sm" className="h-11 md:h-8" onClick={download} disabled={pending} aria-label={`Download OBS log ${file.name}`}>
      <Download aria-hidden />
      Download
    </Button>
  );
}

export function ObsLogList({ diagnosticsRef, files }: { diagnosticsRef: string; files: ObsLogFile[] }) {
  if (files.length === 0) return <p className="text-sm text-muted-foreground">No OBS log covers this range.</p>;
  return (
    <ul className="divide-y rounded-md border">
      {files.map((f) => (
        <ViewableRow
          key={f.name}
          label={`OBS log ${f.name}`}
          load={() => viewObsLogAction({ ref: diagnosticsRef, name: f.name })}
          download={<ObsLogButton diagnosticsRef={diagnosticsRef} file={f} />}
        >
          <span className="min-w-0">
            <span className="block font-mono text-sm break-all">{f.name}</span>
            <span className="block text-xs text-muted-foreground">
              {formatBytes(f.size_bytes)}, last written {formatDateTimeShort(new Date(f.modified_ms).toISOString())}
            </span>
          </span>
        </ViewableRow>
      ))}
    </ul>
  );
}

/** The log lines as one text file: time, service, line. */
export function logText(lines: LogLine[]): string {
  return lines.map((l) => `${new Date(l.timeMs).toISOString()} ${l.service} ${l.line}`).join("\n");
}

export function LogLines({ diagnosticsRef, lines }: { diagnosticsRef: string; lines: LogLine[] }) {
  const [viewing, setViewing] = useState(false);
  if (lines.length === 0) return <p className="text-sm text-muted-foreground">No log lines for this user in this range.</p>;
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs text-muted-foreground">{lines.length} lines, newest last</span>
        <div className="flex flex-wrap gap-2">
          <ViewButton open={viewing} onClick={() => setViewing((v) => !v)} label="server logs" />
          <Button variant="outline" size="sm" className="h-11 md:h-8" onClick={() => saveText(`${diagnosticsRef} server logs.txt`, logText(lines))}>
            <Download aria-hidden />
            Download logs
          </Button>
        </div>
      </div>
      {viewing ? (
        <TextPanel text={logText(lines)} onClose={() => setViewing(false)} />
      ) : (
        <pre className="max-h-96 overflow-auto rounded-md border bg-muted/40 p-2 font-mono text-xs leading-relaxed">
          {lines.map((l, i) => (
            <div key={i} className="whitespace-pre-wrap break-all">
              <span className="text-muted-foreground">{clock(l.timeMs)}</span> <span className="font-semibold">{l.service}</span> {l.line}
            </div>
          ))}
        </pre>
      )}
    </div>
  );
}
