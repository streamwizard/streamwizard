import Link from "next/link";
import { FileArchive, Search, SearchX } from "lucide-react";
import type { LiveDiagnosticsListRow } from "@repo/supabase/queries/live/diagnostics";
import { Badge } from "@repo/ui/components/ui/badge";
import { Button } from "@repo/ui/components/ui/button";
import { Card, CardContent } from "@repo/ui/components/ui/card";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@repo/ui/components/ui/empty";
import { Input } from "@repo/ui/components/ui/input";
import { DataList, type DataColumn } from "@/components/shared/data-list";
import { LocalTime } from "@/components/shared/local-time";
import { PageHeader } from "@/components/shared/page/page-header";
import { TicketFiltersForm } from "@/components/shared/ticket-filters-form";

/** The list has only the start of a note. The rest comes with the bundle, which the admin log keeps track of. */
const NOTE_START = 80;
const noteStart = (note: string) => (note.length > NOTE_START ? `${note.slice(0, NOTE_START).trimEnd()}…` : note);

function columns(showUser: boolean): DataColumn<LiveDiagnosticsListRow>[] {
  return [
    {
      key: "ref",
      header: "Reference",
      mobile: "title",
      cell: (row) => <span className="font-mono font-semibold whitespace-nowrap">{row.ref}</span>,
    },
    ...(showUser
      ? [
          {
            key: "user",
            header: "User",
            // Above the row link, so it opens the user, not the bundle.
            cell: (row: LiveDiagnosticsListRow) => (
              <Link href={`/users/${row.user_id}`} className="relative z-10 underline-offset-4 hover:underline">
                {row.user?.name || "Unknown user"}
              </Link>
            ),
          },
        ]
      : []),
    { key: "sent", header: "Sent", cell: (row) => <LocalTime iso={row.created_at} format="short" className="whitespace-nowrap tabular-nums" /> },
    {
      key: "note",
      header: "Note",
      className: "max-w-64 whitespace-normal",
      cell: (row) => (row.note ? noteStart(row.note) : <span className="text-muted-foreground">None</span>),
    },
    { key: "app", header: "App version", cell: (row) => <span className="tabular-nums @2xl:whitespace-nowrap">{row.app_version}</span> },
    {
      key: "location",
      header: "Location",
      mobile: "badge",
      mobileLabel: "Location",
      cell: (row) => <Badge variant="outline">{row.includes_location ? "Location: yes" : "Location: no"}</Badge>,
    },
  ];
}

export function DiagnosticsView({ rows, search, invalidSearch }: { rows: LiveDiagnosticsListRow[]; search?: string; invalidSearch: boolean }) {
  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Live diagnostics"
        description="What users sent from the StreamWizard Live app. Search the reference id they give you, or open a row. Kept for 30 days."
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
        <DiagnosticsTable rows={rows} />
      )}
    </div>
  );
}

/** One row per bundle; the row opens the bundle page. */
export function DiagnosticsTable({ rows, showUser = true }: { rows: LiveDiagnosticsListRow[]; showUser?: boolean }) {
  return (
    <Card className="py-0">
      <CardContent className="px-0 sm:px-2">
        <DataList rows={rows} rowKey={(r) => r.id} columns={columns(showUser)} rowHref={(r) => `/live-diagnostics/${r.ref}`} />
      </CardContent>
    </Card>
  );
}
