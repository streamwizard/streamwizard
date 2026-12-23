import Link from "next/link";
import type { AdminLogEntry, AdminLogPerson } from "@repo/supabase/queries/platform/admin-actions";
import { Badge } from "@repo/ui/components/ui/badge";
import { DataList, type DataColumn } from "@/components/shared/data-list";
import { LocalTime } from "@/components/shared/local-time";
import { adminActionLabel } from "@/lib/admin-log/actions";

function Person({ person }: { person: AdminLogPerson }) {
  // The id is what's left of a deleted account, so it is the only way to tell two of them apart.
  if (person.deleted) return <span className="text-muted-foreground">Deleted account {person.id.slice(0, 8)}</span>;
  return (
    <Link href={`/users/${person.id}`} className="font-medium underline-offset-4 hover:underline">
      {person.name ?? "No name"}
    </Link>
  );
}

const COLUMNS: DataColumn<AdminLogEntry>[] = [
  {
    key: "what",
    header: "What",
    cell: (row) => adminActionLabel(row.action),
    mobile: "title",
    className: "whitespace-normal",
  },
  { key: "admin", header: "Admin", cell: (row) => <Person person={row.actor} /> },
  { key: "user", header: "For", cell: (row) => (row.subject ? <Person person={row.subject} /> : "–") },
  {
    key: "target",
    header: "On",
    cell: (row) => (row.target ? <span className="font-mono text-xs break-all">{row.target}</span> : "–"),
    className: "whitespace-normal",
  },
  {
    key: "result",
    header: "Result",
    cell: (row) => (row.result === "failed" ? <Badge variant="destructive">Failed</Badge> : <Badge variant="outline">Done</Badge>),
    mobile: "badge",
  },
  {
    key: "when",
    header: "When",
    cell: (row) => <LocalTime iso={row.createdAt} className="text-muted-foreground tabular-nums" />,
  },
];

/** The admin log: who did what, for whom, and whether it worked. */
export function AdminLogList({ rows }: { rows: AdminLogEntry[] }) {
  return <DataList columns={COLUMNS} rows={rows} rowKey={(row) => String(row.id)} />;
}
