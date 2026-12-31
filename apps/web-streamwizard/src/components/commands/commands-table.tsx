"use client";

import { Button, Card, Checkbox, Table, TableBody, TableHead, TableHeader, TableRow } from "@repo/ui";
import { builtinOf } from "@repo/commands/builtins";
import { answerOf, needsLink, type StartedWorkflow } from "@repo/commands/schema";
import type { KnownValues } from "@repo/workflows/definition/saved-values";
import { TriangleAlert } from "lucide-react";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { deleteCommand } from "@/actions/commands/commands";
import { CommandMenu } from "@/components/shared/commands/command-menu";
import { CommandSwitch } from "@/components/shared/commands/command-switch";
import { ValueText } from "@/components/shared/fields/value-pill";
import { RowMenu } from "@/components/shared/row-menu";
import { useSlideRows } from "@/hooks/commands/use-slide-rows";
import { useActionTransition } from "@/hooks/use-action-transition";
import { offeredValues, platformsText, whoText } from "@/lib/commands/describe";
import { isIncomplete } from "@/lib/commands/draft";
import { BY_NAME, sortEntries } from "@/lib/commands/sort";
import { entryType, isRemovable, type TableEntry } from "@/lib/commands/table";
import type { AddedCommand } from "@/server/commands/load";
import { CommandTableRow as Row, type RowProps } from "./commands-table-row";
import { RemoveBar } from "./remove-bar";
import { SortHead, SortMenu } from "./sort-controls";
import { UnnamedRow, WorkflowLink, workflowPath, WorkflowRow } from "./workflow-rows";

const NO_SLASH = {
  reserved: "Not in Discord: the bot has its own command with this name.",
  workflow: "Not in Discord: a workflow there has this name.",
  full: "Not in Discord: your plan is full.",
} as const;

/** What a command that starts a workflow does, or why it can't. */
function StartsText({ workflow, workflowId }: { workflow: StartedWorkflow | null; workflowId: string | null }) {
  if (!workflow || !workflowId) return "The workflow it started is deleted. Pick another one.";
  return (
    <>
      Starts <WorkflowLink id={workflowId} name={workflow.name} />
    </>
  );
}

type CommandRowProps = Pick<CommandsTableProps, "hasDiscord" | "values" | "onEdit"> & Pick<RowProps, "selection"> & { name: string; type: RowProps["type"]; item: AddedCommand };

function CommandRow({ name, type, item, hasDiscord, values, selection, onEdit }: CommandRowProps) {
  const { command, workflow, noSlash, readyMade, tab } = item;
  const labels = useMemo(() => new Map(offeredValues(command.builtin, values).map(({ path, label }) => [path, label])), [command.builtin, values]);
  const builtin = builtinOf(command.builtin);
  const inDiscord = hasDiscord && command.onDiscord;
  const workflowHref = readyMade && command.workflowId ? workflowPath(command.workflowId) : undefined;
  const edit = () => onEdit(item, false);
  const aliases = command.names.slice(1).map((other) => `!${other}`);
  const note = [aliases.length > 0 && `also ${aliases.join(" ")}`, tab ? `from ${tab}` : (builtin || readyMade) && "ready-made"].filter(Boolean).join(" · ");
  const text = () => {
    if (readyMade) return readyMade.description;
    if (command.startsWorkflow) return <StartsText workflow={workflow} workflowId={command.workflowId} />;
    if (builtin && command.answer === null) return builtin.description;
    return (
      <span className="line-clamp-1 @4xl:line-clamp-2">
        <ValueText text={answerOf(command)} labels={labels} />
      </span>
    );
  };

  return (
    <Row
      name={name}
      note={note}
      type={type}
      uses={item.uses}
      text={
        <>
          {text()}
          {inDiscord && noSlash && <span className="block">{NO_SLASH[noSlash]}</span>}
          {inDiscord && !noSlash && needsLink(command) && <span className="block">In Discord for people who connected Twitch.</span>}
        </>
      }
      who={whoText(command, hasDiscord)}
      platforms={hasDiscord ? platformsText(command.onTwitch, command.onDiscord) : null}
      status={
        // A switch that can't go on would only open the window, without saying why.
        isIncomplete(command, workflow) ? (
          <Button variant="outline" size="sm" className="h-11 md:h-8" aria-label={`Fix ${name}`} onClick={() => onEdit(item, true)}>
            Fix
          </Button>
        ) : (
          <CommandSwitch item={item} onIncomplete={() => onEdit(item, true)} />
        )
      }
      menu={<CommandMenu item={item} workflowHref={workflowHref} onEdit={workflowHref ? undefined : edit} />}
      open={workflowHref ?? edit}
      selection={selection}
    />
  );
}

/** A command whose settings can't be read any more. */
function BrokenRow({ id, name, hasDiscord, selection }: Pick<RowProps, "name" | "selection"> & { id: string; hasDiscord: boolean }) {
  const [, startTransition] = useActionTransition();
  const remove = () =>
    startTransition(async () => {
      const { error } = await deleteCommand(id);
      if (error) toast.error(error);
    });
  return (
    <Row
      name={name}
      text={
        <span className="flex gap-2">
          <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
          Something in this command doesn&apos;t work any more, so the bot skips it. Delete it and make it again.
        </span>
      }
      platforms={hasDiscord ? "" : null}
      menu={<RowMenu name={name} remove={{ label: "Delete", title: `Delete ${name}?`, text: "You can't undo this.", onConfirm: remove }} />}
      selection={selection}
    />
  );
}

type CommandsTableProps = {
  entries: readonly TableEntry[];
  hasDiscord: boolean;
  values: KnownValues;
  /** `turnOn`: the switch was pressed, but it first needs an answer. */
  onEdit(item: AddedCommand, turnOn: boolean): void;
  /** Makes the command of a workflow that has none. */
  onName(workflowId: string): void;
};

export function CommandsTable({ entries, hasDiscord, values, onEdit, onName }: CommandsTableProps) {
  const [sort, setSort] = useState(BY_NAME);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const rows = sortEntries(entries, sort);
  const body = useSlideRows(rows.map(({ key }) => key));
  // Only of what is on screen: a search never leaves something selected that you can't see.
  const removable = entries.filter(isRemovable);
  const selected = removable.filter(({ key }) => picked.has(key));
  const isAll = removable.length > 0 && selected.length === removable.length;
  const selectAll = () => setPicked(new Set(removable.map(({ key }) => key)));
  const clear = () => setPicked(new Set());
  const selectionOf = (entry: TableEntry): RowProps["selection"] => {
    if (!isRemovable(entry)) return undefined;
    const others = selected.filter(({ key }) => key !== entry.key).map(({ key }) => key);
    return { isSelected: picked.has(entry.key), onChange: (isSelected) => setPicked(new Set(isSelected ? [...others, entry.key] : others)) };
  };
  return (
    <>
      <Card className="@container gap-0 overflow-hidden py-0">
        <SortMenu sort={sort} onSort={setSort} hasDiscord={hasDiscord} />
        <Table className="block @4xl:table">
          <TableHeader className="hidden @4xl:table-header-group [&_th]:text-muted-foreground">
            <TableRow className="hover:bg-transparent">
              <TableHead className="w-11 p-0">
                <label className="flex size-11 cursor-pointer items-center justify-center">
                  <Checkbox className="border-muted-foreground/60" checked={isAll || (selected.length > 0 && "indeterminate")} disabled={removable.length === 0} onCheckedChange={isAll ? clear : selectAll} aria-label="Select all commands" />
                </label>
              </TableHead>
              <SortHead by="name" sort={sort} onSort={setSort} className="pl-0">
                Command
              </SortHead>
              <SortHead by="type" sort={sort} onSort={setSort} className="min-w-28">
                Type
              </SortHead>
              <TableHead className="w-full">What it does</TableHead>
              <SortHead by="uses" sort={sort} onSort={setSort} className="text-right">
                Used
              </SortHead>
              <SortHead by="who" sort={sort} onSort={setSort} className="min-w-24">
                Who
              </SortHead>
              {hasDiscord && (
                <SortHead by="platforms" sort={sort} onSort={setSort} className="hidden min-w-32 @5xl:table-cell">
                  Works in
                </SortHead>
              )}
              <SortHead by="status" sort={sort} onSort={setSort}>
                Status
              </SortHead>
              <TableHead>
                <span className="sr-only">More</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody ref={body} className="block @4xl:table-row-group">
            {rows.map((entry) => {
              if (entry.kind === "broken") return <BrokenRow key={entry.key} id={entry.id} name={entry.name} hasDiscord={hasDiscord} selection={selectionOf(entry)} />;
              if (entry.kind === "command") return <CommandRow key={entry.key} name={entry.name} type={entryType(entry)} item={entry.item} hasDiscord={hasDiscord} values={values} selection={selectionOf(entry)} onEdit={onEdit} />;
              if (entry.kind === "unnamed") return <UnnamedRow key={entry.key} name={entry.name} workflow={entry.workflow} hasDiscord={hasDiscord} onName={() => onName(entry.workflow.id)} />;
              return <WorkflowRow key={entry.key} name={entry.name} workflow={entry.workflow} hasDiscord={hasDiscord} />;
            })}
          </TableBody>
        </Table>
      </Card>
      {selected.length > 0 && <RemoveBar entries={selected} onSelectAll={isAll ? null : selectAll} onClear={clear} />}
    </>
  );
}
