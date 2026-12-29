import type { TwitchEndpointStat } from "@repo/metrics";
import { Card, CardContent, CardHeader, CardTitle } from "@repo/ui/components/ui/card";
import { DataList } from "@/components/shared/data-list";

const NUMBER_COLUMN = { headClassName: "text-right", className: "text-right tabular-nums" };

/** The endpoints we call most, busiest first. */
export function TwitchEndpointTable({ endpoints }: { endpoints: TwitchEndpointStat[] }) {
  return (
    <Card>
      <CardHeader className="px-4 sm:px-6">
        <CardTitle className="text-base">Busiest endpoints</CardTitle>
      </CardHeader>
      {/* Phone cards run edge to edge; the table keeps the card's padding. */}
      <CardContent className="px-0 sm:px-6">
        {endpoints.length === 0 ? (
          <p className="px-4 py-8 text-center text-sm text-muted-foreground">No calls in this range.</p>
        ) : (
          <DataList
            rows={endpoints.slice(0, 20)}
            rowKey={(row) => `${row.method} ${row.endpoint}`}
            columns={[
              {
                key: "endpoint",
                header: "Endpoint",
                mobile: "title",
                className: "whitespace-normal",
                cell: (row) => (
                  <span className="font-mono text-xs font-normal break-all">
                    {row.method} {row.endpoint}
                  </span>
                ),
              },
              { key: "calls", header: "Calls", ...NUMBER_COLUMN, cell: (row) => row.calls.toLocaleString("en-US") },
              { key: "errors", header: "Errors", ...NUMBER_COLUMN, cell: (row) => row.errors.toLocaleString("en-US") },
              {
                key: "latency",
                header: "Avg latency",
                ...NUMBER_COLUMN,
                cell: (row) => (row.avgDurationMs === null ? "—" : `${Math.round(row.avgDurationMs)}ms`),
              },
            ]}
          />
        )}
      </CardContent>
    </Card>
  );
}
