"use client";

import { Card, Table, TableBody, TableHead, TableHeader, TableRow } from "@repo/ui";
import { type ReactNode, useState } from "react";
import { deleteWorkflows } from "@/actions/workflows/delete-many";
import { ALL_TYPES, NothingFound, SearchField, TypeFilter } from "@/components/shared/table/filters";
import { SelectAllHead } from "@/components/shared/table/rows";
import { SelectionBar } from "@/components/shared/table/selection-bar";
import { SortHead, SortMenu } from "@/components/shared/table/sort-controls";
import { useSelection } from "@/hooks/use-selection";
import { useSlideRows } from "@/hooks/use-slide-rows";
import { requestOrFail } from "@/lib/actions/guard-request";
import type { ShareStatus } from "@/lib/workflows/share-status";
import { BY_NAME, deleteText, findWorkflows, type ListedWorkflow, type SortColumn, sortWorkflows, startType, typesIn } from "@/lib/workflows/table";
import { WorkflowRow } from "./workflow-row";

type WorkflowListProps = {
  workflows: ListedWorkflow[];
  sharing: Record<string, ShareStatus | null>;
  /** Next to the search: how many the plan has room for. */
  room?: ReactNode;
};

const SORTS: Record<SortColumn, string> = { name: "Name", type: "Type", lastRun: "Last run", status: "On or off" };
/** With fewer than this, everything is on screen already. */
const SEARCH_FROM = 6;

function WorkflowsTable({ workflows, sharing }: Omit<WorkflowListProps, "room">) {
  const [sort, setSort] = useState(BY_NAME);
  const rows = sortWorkflows(workflows, sort);
  const body = useSlideRows(rows.map(({ id }) => id));
  const { selected, isAll, selectAll, clear, of } = useSelection(workflows, ({ id }) => id);
  const remove = () =>
    requestOrFail(
      () => deleteWorkflows(selected.map(({ id }) => id)),
      (error) => ({ success: false, error }),
      "StreamWizard didn't answer. Refresh the page to see what's gone before you try again.",
    );
  return (
    <>
      <Card className="@container gap-0 overflow-hidden py-0">
        <SortMenu sort={sort} onSort={setSort} options={SORTS} />
        <Table className="block @4xl:table">
          <TableHeader className="hidden @4xl:table-header-group [&_th]:text-muted-foreground">
            <TableRow className="hover:bg-transparent">
              <SelectAllHead label="Select all workflows" isAll={isAll} isSome={selected.length > 0} disabled={false} onPress={isAll ? clear : selectAll} />
              <SortHead by="name" sort={sort} onSort={setSort} className="pl-0">
                Workflow
              </SortHead>
              <SortHead by="type" sort={sort} onSort={setSort} className="min-w-32">
                Type
              </SortHead>
              <TableHead className="w-full">What starts it</TableHead>
              <SortHead by="lastRun" isMostFirst sort={sort} onSort={setSort} className="min-w-36">
                Last run
              </SortHead>
              <SortHead by="status" sort={sort} onSort={setSort}>
                Status
              </SortHead>
              <TableHead>
                <span className="sr-only">More</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody ref={body} className="block @4xl:table-row-group">
            {rows.map((workflow) => (
              <WorkflowRow key={workflow.id} workflow={workflow} shareStatus={sharing[workflow.id] ?? null} selection={of(workflow)} />
            ))}
          </TableBody>
        </Table>
      </Card>
      {selected.length > 0 && (
        <SelectionBar
          count={selected.length}
          what="workflow"
          action={{ label: "Delete", done: "deleted" }}
          text={deleteText(selected, sharing)}
          onRemove={remove}
          onSelectAll={isAll ? null : selectAll}
          onClear={clear}
        />
      )}
    </>
  );
}

/** The streamer's own workflows: each row opens the builder and has its own on/off switch. */
export function WorkflowList({ workflows, sharing, room }: WorkflowListProps) {
  const [search, setSearch] = useState("");
  const [type, setType] = useState(ALL_TYPES);
  const canSearch = workflows.length >= SEARCH_FROM;
  const types = typesIn(workflows.map(({ triggerType }) => startType(triggerType)));
  const found = canSearch ? findWorkflows(workflows, search, types.includes(type) ? type : null) : workflows;
  const showAll = () => {
    setSearch("");
    setType(ALL_TYPES);
  };
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        {canSearch && (
          <>
            <SearchField label="Search your workflows" value={search} onChange={setSearch} />
            <TypeFilter types={types} value={type} onChange={setType} />
          </>
        )}
        {room}
      </div>
      {found.length > 0 ? (
        <WorkflowsTable workflows={found} sharing={sharing} />
      ) : (
        <Card className="py-0">
          <NothingFound what="workflow" onShowAll={showAll} />
        </Card>
      )}
    </div>
  );
}
