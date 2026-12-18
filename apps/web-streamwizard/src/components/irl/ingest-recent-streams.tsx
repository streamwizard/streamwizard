import { Circle } from "lucide-react";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@repo/ui";
import type { RecentIngestSession } from "@repo/supabase/queries/ingest/ingest";
import { formatDuration } from "@/lib/format";

function formatStart(value: string) {
  return new Date(value).toLocaleString("en-GB", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

// An open session older than this most likely ended without a close (crashed node).
const STALE_OPEN_MS = 12 * 60 * 60 * 1000;

function cells(s: RecentIngestSession, keyLabels: Record<string, string>, now: number) {
  return {
    start: formatStart(s.started_at),
    key: keyLabels[s.key_id] ?? "Deleted key",
    type: s.protocol.toUpperCase(),
    length: s.ended_at ? (
      formatDuration(Math.max(0, Math.round((Date.parse(s.ended_at) - Date.parse(s.started_at)) / 1000)))
    ) : now - Date.parse(s.started_at) > STALE_OPEN_MS ? (
      "Unknown"
    ) : (
      // Icon plus word: an open session is live (or ended without a close).
      <span className="inline-flex items-center gap-1.5">
        <Circle className="size-2.5 fill-current" aria-hidden />
        Live
      </span>
    ),
    bitrate: s.last_bitrate_kbps != null ? `${Math.round(s.last_bitrate_kbps)} kbps` : "No data",
  };
}

/** The user's last few streams: when, which key, SRT or SRTLA, how long, last bitrate. */
export function IngestRecentStreams({
  sessions,
  failed = false,
  keyLabels,
  now,
}: {
  sessions: RecentIngestSession[];
  failed?: boolean;
  keyLabels: Record<string, string>;
  /** Request time, to tell a live session from one that never closed. */
  now: number;
}) {
  const rows = sessions.map((s) => ({ id: s.id, ...cells(s, keyLabels, now) }));
  return (
    <Card>
      <CardHeader>
        <CardTitle>Recent streams</CardTitle>
        <CardDescription>Your latest streams from other apps, newest first.</CardDescription>
      </CardHeader>
      <CardContent>
        {failed ? (
          <p className="text-muted-foreground text-sm">Couldn&apos;t load your recent streams.</p>
        ) : rows.length === 0 ? (
          <p className="text-muted-foreground text-sm">No streams yet. They show up here after your first one.</p>
        ) : (
          <>
            {/* Narrow: one stacked entry per stream instead of a table that scrolls sideways. */}
            <ul className="divide-y text-sm tabular-nums sm:hidden">
              {rows.map((r) => (
                <li key={r.id} className="space-y-1 py-3 first:pt-0 last:pb-0">
                  <p className="flex justify-between gap-3">
                    <span className="font-medium">{r.start}</span>
                    <span className="truncate">{r.key}</span>
                  </p>
                  <p className="text-muted-foreground flex flex-wrap gap-x-3">
                    <span>{r.type}</span>
                    <span>{r.length}</span>
                    <span>{r.bitrate}</span>
                  </p>
                </li>
              ))}
            </ul>
            <div className="hidden sm:block">
              <Table className="tabular-nums">
                <TableHeader>
                  <TableRow>
                    <TableHead>Started</TableHead>
                    <TableHead>Key</TableHead>
                    <TableHead>Type</TableHead>
                    <TableHead className="text-right">Length</TableHead>
                    <TableHead className="text-right">Last bitrate</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rows.map((r) => (
                    <TableRow key={r.id}>
                      <TableCell>{r.start}</TableCell>
                      <TableCell>
                        <div className="max-w-40 truncate">{r.key}</div>
                      </TableCell>
                      <TableCell>{r.type}</TableCell>
                      <TableCell className="text-right">{r.length}</TableCell>
                      <TableCell className="text-right">{r.bitrate}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}
