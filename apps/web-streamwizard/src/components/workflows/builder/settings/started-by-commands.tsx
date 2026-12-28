"use client";

import { Button, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@repo/ui";
import { Plus } from "lucide-react";
import { useState } from "react";
import { CommandControls } from "@/components/shared/commands/command-controls";
import { CommandWindow } from "@/components/shared/commands/command-window";
import { PermissionBanner } from "@/components/shared/commands/permission-banner";
import { whoText } from "@/lib/commands/describe";
import { type CommandDraft, newDraft, toDraft } from "@/lib/commands/draft";
import type { OwnCommand } from "@/server/commands/load";
import { useWorkflowBuilderStore } from "@/stores/workflow-builder-store";
import { useBuilderOptions } from "../builder-options";
import { useBuilderSave } from "../builder-save";
import { useBuilderStatus } from "../builder-status";

/** What a command does now, for picking one that is there already. */
function doesNow({ command, workflow }: OwnCommand): string {
  if (!command.startsWorkflow) return "Gives an answer";
  return workflow ? `Starts ${workflow.name}` : "Does nothing now";
}

/** The commands that start this workflow, on the trigger "Someone uses my command": add, change and delete them right here. */
export function StartedByCommands() {
  const { startedBy, discord, values } = useBuilderOptions();
  const { workflowId, isSaved, bot, granted } = startedBy;
  const { enabled } = useBuilderStatus();
  const { busy, saveThen } = useBuilderSave();
  const workflowName = useWorkflowBuilderStore((s) => s.name);
  const [editing, setEditing] = useState<{ id: string | null; draft: CommandDraft } | null>(null);

  const mine = startedBy.commands.filter(({ command }) => command.workflowId === workflowId);
  const others = startedBy.commands.filter(({ command }) => command.workflowId !== workflowId);
  const hasDiscord = bot === "ready";
  const open = (item: OwnCommand | null, turnOn: boolean) => {
    const draft = item ? toDraft(item.command) : newDraft();
    setEditing({ id: item?.id ?? null, draft: { ...draft, startsWorkflow: true, workflowId, enabled: turnOn || draft.enabled } });
  };
  // A command can only start a workflow that is saved with this trigger.
  const add = (item: OwnCommand | null) => (isSaved ? open(item, true) : saveThen(() => open(item, true)));

  const addButton = (
    <Button type="button" variant="outline" className="h-11 w-full md:h-9" disabled={busy} onClick={others.length === 0 ? () => add(null) : undefined}>
      <Plus aria-hidden /> {isSaved ? "Add a command" : "Save and add a command"}
    </Button>
  );

  return (
    <section className="space-y-3">
      <h3 className="text-sm font-medium">Commands that start it</h3>
      {mine.length === 0 ? (
        <p className="text-muted-foreground text-sm">None yet. Add one, like !hype.</p>
      ) : (
        <ul className="divide-y rounded-lg border">
          {mine.map((item) => (
            <li key={item.id} className="flex items-center gap-2 p-3">
              <div className="min-w-0 flex-1 text-sm [overflow-wrap:anywhere]">
                <p className="font-medium">{item.command.names.map((name) => `!${name}`).join(" ")}</p>
                <p className="text-muted-foreground text-xs">{whoText(item.command, hasDiscord)}</p>
              </div>
              <CommandControls item={item} onEdit={(turnOn) => open(item, turnOn)} />
            </li>
          ))}
        </ul>
      )}
      <PermissionBanner items={mine} allowed={{ granted, hasDiscord }} next={`/dashboard/workflows/${workflowId}`} />
      {others.length === 0 ? (
        addButton
      ) : (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>{addButton}</DropdownMenuTrigger>
          <DropdownMenuContent className="max-h-80 w-(--radix-dropdown-menu-trigger-width)">
            <DropdownMenuItem className="min-h-11 md:min-h-0" onSelect={() => add(null)}>
              <Plus aria-hidden /> New command
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuLabel>Or use one you have</DropdownMenuLabel>
            {others.map((item) => (
              <DropdownMenuItem key={item.id} className="min-h-11 md:min-h-0" onSelect={() => add(item)}>
                <span className="shrink-0">!{item.command.names[0]}</span>
                <span className="text-muted-foreground ml-auto truncate text-xs">{doesNow(item)}</span>
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
      {editing && (
        <CommandWindow
          {...editing}
          isInWorkflow
          startable={[{ id: workflowId, name: workflowName, enabled }]}
          bot={bot}
          discord={discord}
          values={values}
          granted={granted}
          onClose={() => setEditing(null)}
        />
      )}
    </section>
  );
}
