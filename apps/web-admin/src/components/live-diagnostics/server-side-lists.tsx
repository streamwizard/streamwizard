"use client";

import { useMemo, useState } from "react";
import { Download } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@repo/ui/components/ui/button";
import { downloadObsLogAction, viewObsLogAction } from "@/actions/live-diagnostics/server-logs";
import { FilterChip, toggled } from "@/components/live-diagnostics/filter-chip";
import { Moment } from "@/components/live-diagnostics/moment";
import { ShortId } from "@/components/live-diagnostics/short-id";
import { TextPanel, ViewableRow } from "@/components/live-diagnostics/text-view";
import { LocalTime } from "@/components/shared/local-time";
import { useActionTransition } from "@/hooks/use-action-transition";
import { formatBytes } from "@/lib/format";
import type { LogLine } from "@/lib/live-diagnostics/loki";
import type { ObsLogFile } from "@/lib/live-diagnostics/obs-logs";
import { formatLogLine, LOKI_SERVICES } from "@/lib/live-diagnostics/log-format";
import type { ServerSessionRow } from "@/lib/live-diagnostics/server-side";
import { formatLocalTime } from "@/lib/local-time";

// The lists of what our servers know about a bundle. Every text here was redacted
// on the server; downloads are built from that same text.

/** "18:08:03.002" in the reader's own time zone. */
const clock = (ms: number) => `${formatLocalTime(new Date(ms), "clockSeconds")}.${String(ms % 1000).padStart(3, "0")}`;

/** Saves `text` as a file in the browser. */
function saveText(name: string, text: string) {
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
        <li key={s.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2">
          <ShortId id={s.id} label="session id" />
          <span className="wrap-anywhere">{s.keyLabel ?? "Unknown key"}</span>
          <span className="text-muted-foreground tabular-nums">
            <LocalTime iso={s.createdAt} format="short" /> to {s.endedAt ? <LocalTime iso={s.endedAt} format="short" /> : "still open"}
            {s.endKind && s.endKind !== "ended" && ` (${s.endKind})`}
            {s.latencyMs != null && `, delay ${s.latencyMs} ms`}
          </span>
          {s.nodeId && (
            <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
              node <ShortId id={s.nodeId} label="node id" />
            </span>
          )}
        </li>
      ))}
    </ul>
  );
}

function ObsLogButton({ diagnosticsRef, file }: { diagnosticsRef: string; file: ObsLogFile }) {
  const [pending, start] = useActionTransition();
  const download = () =>
    start(async () => {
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
          viewer={{ note: "Times in OBS logs are UTC." }}
          load={() => viewObsLogAction({ ref: diagnosticsRef, name: f.name })}
          download={<ObsLogButton diagnosticsRef={diagnosticsRef} file={f} />}
        >
          <span className="min-w-0">
            <span className="block font-mono text-sm break-all">{f.name}</span>
            <span className="block text-xs text-muted-foreground">
              {formatBytes(f.size_bytes)}, last written <Moment ms={f.modified_ms} />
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

/**
 * The lines in the viewer: local time, service, then the line without its own
 * timestamp, JSON made readable, no colour codes, and the bundle's own user id
 * as "this user". The download keeps the lines as they are.
 */
export const viewText = (lines: LogLine[], userId: string) =>
  lines.map((l) => `${clock(l.timeMs)} ${l.service} ${formatLogLine(l.line).replaceAll(userId, "this user")}`).join("\n");

const serviceOrder = (s: string) => {
  const i = (LOKI_SERVICES as readonly string[]).indexOf(s);
  return i === -1 ? LOKI_SERVICES.length : i;
};

export function LogLines({ diagnosticsRef, lines, userId }: { diagnosticsRef: string; lines: LogLine[]; userId: string }) {
  const [services, setServices] = useState<Set<string>>(() => new Set());
  const counts = useMemo(() => {
    const map = new Map<string, number>();
    for (const l of lines) map.set(l.service, (map.get(l.service) ?? 0) + 1);
    return [...map].sort(([a], [b]) => serviceOrder(a) - serviceOrder(b) || a.localeCompare(b));
  }, [lines]);
  const text = useMemo(() => viewText(services.size ? lines.filter((l) => services.has(l.service)) : lines, userId), [lines, services, userId]);
  if (lines.length === 0) return <p className="text-sm text-muted-foreground">No log lines for this user in this range.</p>;
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs text-muted-foreground">{lines.length} lines, newest last. Your time zone.</span>
        <Button variant="outline" size="sm" className="h-11 md:h-8" onClick={() => saveText(`${diagnosticsRef} server logs.txt`, logText(lines))}>
          <Download aria-hidden />
          Download logs
        </Button>
      </div>
      <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Show only these services">
        {counts.map(([service, count]) => (
          <FilterChip
            key={service}
            label={service}
            count={count}
            pressed={services.has(service)}
            onPressedChange={(on) => setServices((current) => toggled(current, service, on))}
          />
        ))}
      </div>
      <TextPanel text={text} />
    </div>
  );
}
