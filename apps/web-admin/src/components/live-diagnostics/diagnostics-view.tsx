import Link from "next/link";
import { FileArchive, Search, SearchX } from "lucide-react";
import type { LiveDiagnosticsListRow } from "@repo/supabase/queries/live/diagnostics";
import { Badge } from "@repo/ui/components/ui/badge";
import { Button } from "@repo/ui/components/ui/button";
import { Card, CardContent } from "@repo/ui/components/ui/card";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@repo/ui/components/ui/empty";
import { Input } from "@repo/ui/components/ui/input";
import { BundleFileRow } from "@/components/live-diagnostics/download-file-button";
import { ServerSideSection } from "@/components/live-diagnostics/server-side-section";
import { DataList, type DataColumn } from "@/components/shared/data-list";
import { PageHeader } from "@/components/shared/page/page-header";
import { TicketFiltersForm } from "@/components/shared/ticket-filters-form";
import { formatDateTime, formatDateTimeShort } from "@/lib/discord/tickets/tickets";
import { formatBytes } from "@/lib/users/users";

const timeRange = (from: number | null, to: number | null) =>
  from && to ? `${formatDateTimeShort(new Date(from).toISOString())} to ${formatDateTimeShort(new Date(to).toISOString())}` : "No time range";

const COLUMNS: DataColumn<LiveDiagnosticsListRow>[] = [
  {
    key: "ref",
    header: "Reference",
    mobile: "title",
    cell: (row) => <span className="font-mono font-semibold whitespace-nowrap">{row.ref}</span>,
  },
  {
    key: "user",
    header: "User",
    cell: (row) => (
      <Link href={`/users/${row.user_id}`} className="underline-offset-4 hover:underline">
        <span className="block">{row.user?.name || "Unknown user"}</span>
        {row.user?.email && <span className="block text-xs text-muted-foreground">{row.user.email}</span>}
      </Link>
    ),
  },
  { key: "sent", header: "Sent", cell: (row) => <span className="whitespace-nowrap">{formatDateTime(row.created_at)}</span> },
  {
    key: "phone",
    header: "App and phone",
    cell: (row) => (
      <span className="block text-sm">
        <span className="block">{row.app_version}</span>
        <span className="block text-xs text-muted-foreground">
          {row.device}, Android {row.android}
        </span>
      </span>
    ),
  },
  {
    key: "location",
    header: "Location",
    mobile: "badge",
    mobileLabel: "Location",
    cell: (row) => <Badge variant={row.includes_location ? "default" : "secondary"}>{row.includes_location ? "Location: yes" : "Location: no"}</Badge>,
  },
  { key: "expires", header: "Expires", cell: (row) => <span className="whitespace-nowrap">{formatDateTime(row.expires_at)}</span> },
];

function BundleDetails({ row }: { row: LiveDiagnosticsListRow }) {
  return (
    <div className="space-y-3 px-4 pb-4">
      <p className="text-sm">
        <span className="text-muted-foreground">Note: </span>
        {row.note ? <span className="whitespace-pre-wrap break-words">{row.note}</span> : <span className="text-muted-foreground">None</span>}
      </p>
      <ul className="divide-y rounded-md border">
        {row.files.map((file) => (
          <BundleFileRow key={file.name} diagnosticsRef={row.ref} name={file.name}>
            <span className="min-w-0">
              <span className="block font-mono text-sm break-all">{file.name}</span>
              <span className="block text-xs text-muted-foreground">
                {file.kind}, {formatBytes(file.size_bytes)}, {timeRange(file.from_ms, file.to_ms)}
              </span>
            </span>
          </BundleFileRow>
        ))}
      </ul>
      <ServerSideSection diagnosticsRef={row.ref} />
    </div>
  );
}

export function DiagnosticsView({ rows, search, invalidSearch }: { rows: LiveDiagnosticsListRow[]; search?: string; invalidSearch: boolean }) {
  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Live diagnostics"
        description="Bundles the StreamWizard Live app sent when a user tapped Send. Find one by the reference id the user gives you. Kept for 30 days."
      />

      <TicketFiltersForm action="/live-diagnostics" className="flex flex-wrap items-center gap-2">
        <Input
          name="q"
          defaultValue={search}
          placeholder="Reference id, like SWD-7K3M-Q9XA"
          aria-label="Search by reference id"
          className="h-11 basis-full font-mono md:h-9 lg:basis-64 lg:flex-1"
        />
        <Button type="submit" variant="secondary" className="h-11 md:h-9">
          <Search aria-hidden />
          Search
        </Button>
        {search && (
          <Button variant="ghost" className="h-11 md:h-9" asChild>
            <Link href="/live-diagnostics">Clear</Link>
          </Button>
        )}
      </TicketFiltersForm>

      {rows.length === 0 ? (
        <Empty className="border">
          <EmptyHeader>
            <EmptyMedia variant="icon">{search ? <SearchX /> : <FileArchive />}</EmptyMedia>
            <EmptyTitle>{invalidSearch ? "That isn't a reference id" : search ? "No bundle with that reference" : "No bundles yet"}</EmptyTitle>
            <EmptyDescription>
              {invalidSearch
                ? "A reference id is SWD- and 8 letters and digits, like SWD-7K3M-Q9XA."
                : search
                  ? "It may have expired: bundles are kept for 30 days."
                  : "Bundles show up here when someone sends one from the app."}
            </EmptyDescription>
          </EmptyHeader>
          {search && (
            <EmptyContent>
              <Button variant="outline" className="h-11 md:h-8" asChild>
                <Link href="/live-diagnostics">Show all</Link>
              </Button>
            </EmptyContent>
          )}
        </Empty>
      ) : (
        <DiagnosticsBundles rows={rows} />
      )}
    </div>
  );
}

/** One card per bundle: summary, files (View, Download) and the server side. */
export function DiagnosticsBundles({ rows }: { rows: LiveDiagnosticsListRow[] }) {
  return (
    <div className="space-y-4">
      {rows.map((row) => (
        <Card key={row.id} className="py-0">
          <CardContent className="px-0 sm:px-2">
            <DataList rows={[row]} rowKey={(r) => r.id} columns={COLUMNS} />
            <BundleDetails row={row} />
          </CardContent>
        </Card>
      ))}
    </div>
  );
}
