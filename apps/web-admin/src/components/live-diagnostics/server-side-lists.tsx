"use client";

import { useMemo, useTransition } from "react";
import { Download } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@repo/ui/components/ui/button";
import { downloadObsLogAction, viewObsLogAction } from "@/actions/live-diagnostics/server-side";
import { LocalTime } from "@/components/live-diagnostics/local-time";
import { ShortId } from "@/components/live-diagnostics/short-id";
import { TextPanel, ViewableRow } from "@/components/live-diagnostics/text-view";
import type { LogLine } from "@/lib/live-diagnostics/loki";
import type { ObsLogFile } from "@/lib/live-diagnostics/obs-logs";
import { formatLogLine } from "@/lib/live-diagnostics/log-format";
import type { ServerSessionRow } from "@/lib/live-diagnostics/server-side";
import { formatBytes } from "@/lib/users/users";

// The lists of the "Server side" section. Every text here was redacted on the
// server; downloads are built from that same text.

const clock = (ms: number) =>
  new Date(ms).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", second: "2-digit", fractionalSecondDigits: 3 });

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
        <li key={s.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2">
          <ShortId id={s.id} label="session id" />
          <span>{s.keyLabel ?? "Unknown key"}</span>
          <span className="text-muted-foreground tabular-nums">
            <LocalTime iso={s.createdAt} /> to {s.endedAt ? <LocalTime iso={s.endedAt} /> : "still open"}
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
          viewer={{ note: "Times in OBS logs are UTC." }}
          load={() => viewObsLogAction({ ref: diagnosticsRef, name: f.name })}
          download={<ObsLogButton diagnosticsRef={diagnosticsRef} file={f} />}
        >
          <span className="min-w-0">
            <span className="block font-mono text-sm break-all">{f.name}</span>
            <span className="block text-xs text-muted-foreground">
              {formatBytes(f.size_bytes)}, last written <LocalTime ms={f.modified_ms} />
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

/** The lines in the viewer: local time, service, JSON lines made readable, no colour codes. */
export const viewText = (lines: LogLine[]) => lines.map((l) => `${clock(l.timeMs)} ${l.service} ${formatLogLine(l.line)}`).join("\n");

export function LogLines({ diagnosticsRef, lines }: { diagnosticsRef: string; lines: LogLine[] }) {
  const text = useMemo(() => viewText(lines), [lines]);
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
      <TextPanel text={text} />
    </div>
  );
}
