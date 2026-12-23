"use client";

import useSWR from "swr";
import { Card, CardContent, CardHeader, CardTitle, Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@repo/ui";
import { ChartUnavailable } from "@/components/shared/charts/chart-kit";
import { fetcher } from "@/lib/utils";
import { useRefreshInterval } from "@/providers/refresh-interval-context";
import { useTimeRange } from "@/providers/time-range-context";
import type { WsTopMessageTypePoint } from "@repo/metrics";

interface Props {
  /** Null when it couldn't be read. */
  initialData: WsTopMessageTypePoint[] | null;
}

export function WsTopEventsTable({ initialData }: Props) {
  const { interval } = useRefreshInterval();
  const { range } = useTimeRange();
  const { data: raw } = useSWR<{ topMessageTypes: WsTopMessageTypePoint[] | null }>(
    `/api/metrics/ws?range=${range.fluxRange}&window=${range.window}`,
    fetcher,
    { fallbackData: { topMessageTypes: initialData }, refreshInterval: interval }
  );

  const { topMessageTypes: rows = initialData } = raw ?? {};
  if (rows === null) return <ChartUnavailable title="Top event types" />;

  const total = rows.reduce((acc, r) => acc + r.count, 0);

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Top event types</CardTitle>
      </CardHeader>
      <CardContent className="p-0">
        <Table>
          <TableHeader>
            <TableRow>
              {/* The rank is the row order: it only earns a column when there is room. */}
              <TableHead className="hidden sm:table-cell">#</TableHead>
              <TableHead>Event type</TableHead>
              <TableHead className="text-right">Count</TableHead>
              <TableHead className="text-right">Share</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.length === 0 ? (
              <TableRow>
                <TableCell colSpan={4} className="text-center text-muted-foreground py-8">
                  No messages in this time range
                </TableCell>
              </TableRow>
            ) : (
              rows.map((row, i) => (
                <TableRow key={row.messageType}>
                  <TableCell className="hidden w-8 text-xs text-muted-foreground sm:table-cell">{i + 1}</TableCell>
                  {/* Wraps, so a long type name never pushes the counts off a phone. */}
                  <TableCell className="font-mono text-xs break-all whitespace-normal">{row.messageType}</TableCell>
                  <TableCell className="text-right tabular-nums">{row.count.toLocaleString()}</TableCell>
                  <TableCell className="text-right tabular-nums text-muted-foreground">
                    {total > 0 ? `${((row.count / total) * 100).toFixed(1)}%` : "—"}
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}
