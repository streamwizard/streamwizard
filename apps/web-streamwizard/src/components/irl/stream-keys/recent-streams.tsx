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
import { ingestProtocolName } from "@repo/schemas/ingest-protocol";
import type { RecentIngestSession } from "@repo/supabase/queries/ingest/user-sessions";
import { LocalDateTime } from "@/components/shared/local-date-time";
import { formatDuration } from "@/lib/format";

// An open session older than this most likely ended without a close (crashed node).
const STALE_OPEN_MS = 12 * 60 * 60 * 1000;

function cells(session: RecentIngestSession, keyLabels: Record<string, string>, now: number) {
  const started = Date.parse(session.started_at);
  return {
    id: session.id,
    start: <LocalDateTime iso={session.started_at} />,
    key: keyLabels[session.key_id] ?? "Deleted key",
    type: ingestProtocolName(session.protocol),
    length: session.ended_at ? (
      formatDuration(Math.max(0, Math.round((Date.parse(session.ended_at) - started) / 1000)))
    ) : now - started > STALE_OPEN_MS ? (
      "Unknown"
    ) : (
      // Icon plus word: an open session is live.
      <span className="inline-flex items-center gap-1.5">
        <Circle className="size-2.5 fill-current" aria-hidden />
        Live
      </span>
    ),
    bitrate: session.last_bitrate_kbps != null ? `${Math.round(session.last_bitrate_kbps)} kbps` : "No data",
  };
}

interface RecentStreamsProps {
  /** Null when they couldn't be read. */
  sessions: RecentIngestSession[] | null;
  keyLabels: Record<string, string>;
  /** When they were read, to tell a running stream from one that never closed. */
  now: number;
}

/** The user's last few streams from other apps: when, which key, SRT or SRTLA, how long, average bitrate. */
export function RecentStreams({ sessions, keyLabels, now }: RecentStreamsProps) {
  const rows = sessions?.map((session) => cells(session, keyLabels, now));
  return (
    <Card>
      <CardHeader>
        <CardTitle>Recent streams</CardTitle>
        <CardDescription>Your latest streams from other apps, newest first.</CardDescription>
      </CardHeader>
      <CardContent className="@container">
        {!rows ? (
          <p className="text-muted-foreground text-sm">Couldn&apos;t load your recent streams. Refresh the page to try again.</p>
        ) : rows.length === 0 ? (
          <p className="text-muted-foreground text-sm">No streams yet. They show up here after your first one.</p>
        ) : (
          <>
            {/* A narrow card: one stacked entry per stream instead of a table that scrolls sideways. */}
            <ul className="divide-y text-sm tabular-nums @min-[40rem]:hidden">
              {rows.map((row) => (
                <li key={row.id} className="space-y-1 py-3 first:pt-0 last:pb-0">
                  <p className="flex justify-between gap-3">
                    <span className="shrink-0 font-medium">{row.start}</span>
                    <span className="truncate">{row.key}</span>
                  </p>
                  <p className="text-muted-foreground flex flex-wrap gap-x-3">
                    <span>{row.type}</span>
                    <span>{row.length}</span>
                    <span>{row.bitrate}</span>
                  </p>
                </li>
              ))}
            </ul>
            <div className="hidden @min-[40rem]:block">
              <Table className="tabular-nums">
                <TableHeader>
                  <TableRow>
                    <TableHead>Started</TableHead>
                    <TableHead>Key</TableHead>
                    <TableHead>Type</TableHead>
                    <TableHead className="text-right">Length</TableHead>
                    <TableHead className="text-right">Average bitrate</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rows.map((row) => (
                    <TableRow key={row.id}>
                      <TableCell>{row.start}</TableCell>
                      <TableCell>
                        <div className="max-w-40 truncate">{row.key}</div>
                      </TableCell>
                      <TableCell>{row.type}</TableCell>
                      <TableCell className="text-right">{row.length}</TableCell>
                      <TableCell className="text-right">{row.bitrate}</TableCell>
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
