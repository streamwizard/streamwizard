import { Card, CardContent, CardHeader, CardTitle } from "@repo/ui/components/ui/card";
import type { BackgroundJob } from "@repo/schemas/background-jobs";
import { DataList, type DataColumn } from "@/components/shared/data-list";
import { StatusIndicator } from "@/components/shared/status-indicator";

const columns: DataColumn<BackgroundJob>[] = [
  { key: "name", header: "Job", mobile: "title", cell: (job) => <span className="font-mono text-xs font-normal break-all">{job.name}</span> },
  {
    key: "state",
    header: "State",
    mobile: "badge",
    cell: (job) => <StatusIndicator status={job.on ? "ok" : "warn"} label={job.on ? "On" : "Off"} />,
  },
  {
    key: "needs",
    header: "Needs",
    className: "whitespace-normal",
    cell: (job) => (job.on ? "—" : <span className="font-mono text-xs break-all">{job.needs.join(", ")}</span>),
  },
];

/** What rest-api does by itself in this environment, and what an off job waits for. Null when rest-api didn't say. */
export function BackgroundJobs({ jobs }: { jobs: BackgroundJob[] | null }) {
  const off = jobs?.filter((job) => !job.on).length ?? 0;
  return (
    <Card>
      <CardHeader className="px-4 sm:px-6">
        <CardTitle className="text-base">Background jobs</CardTitle>
        <p className="text-sm text-muted-foreground">
          {jobs === null
            ? "rest-api didn't give the list. Refresh, or check that it knows web-admin's key (REST_API_SERVICE_JWKS)."
            : off === 0
              ? "All of them are on."
              : `${off} of ${jobs.length} are off. An off job starts once rest-api restarts with the settings it needs.`}
        </p>
      </CardHeader>
      {jobs && (
        <CardContent className="px-0 sm:px-6">
          <DataList columns={columns} rows={jobs} rowKey={(job) => job.name} />
        </CardContent>
      )}
    </Card>
  );
}
