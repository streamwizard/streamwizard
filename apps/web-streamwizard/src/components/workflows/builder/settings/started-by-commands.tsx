"use client";

import { Button, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger, Label } from "@repo/ui";
import { Plus, SlidersHorizontal } from "lucide-react";
import { useId, useState } from "react";
import { CommandMenu } from "@/components/shared/commands/command-menu";
import { CommandWindow } from "@/components/shared/commands/command-window";
import { FieldError } from "@/components/shared/commands/field-error";
import { NameField } from "@/components/shared/commands/name-field";
import { OtherNamesInput } from "@/components/shared/commands/other-names-input";
import { PermissionBanner } from "@/components/shared/commands/permission-banner";
import { WhoSection } from "@/components/shared/commands/who-section";
import { CooldownField } from "@/components/shared/fields/cooldown-field";
import type { CommandDraft } from "@/lib/commands/draft";
import { NEW_COMMAND_KEY, newEdit, savedEdit } from "@/lib/workflows/command-edits";
import type { OwnCommand } from "@/server/commands/load";
import { useWorkflowBuilderStore } from "@/stores/workflow-builder-store";
import { useBuilderOptions } from "../builder-options";
import { useBuilderStatus } from "../builder-status";

/** What a command does now, for picking one that is there already. */
function doesNow({ command, workflow }: OwnCommand): string {
  if (!command.startsWorkflow) return "Gives an answer";
  return workflow ? `Starts ${workflow.name}` : "Does nothing now";
}

/** The commands that start this workflow, as settings of the trigger "Someone uses my command". Save saves them along with the workflow. */
export function StartedByCommands() {
  const id = useId();
  const { startedBy, discord, values } = useBuilderOptions();
  const { workflowId, bot, granted } = startedBy;
  const { enabled } = useBuilderStatus();
  const workflowName = useWorkflowBuilderStore((s) => s.name);
  const edits = useWorkflowBuilderStore((s) => s.commandEdits);
  const openCommand = useWorkflowBuilderStore((s) => s.openCommand);
  const errorsByCommand = useWorkflowBuilderStore((s) => s.commandErrors);
  const { showCommand, editCommand, dropCommand } = useWorkflowBuilderStore.getState();
  const [showAll, setShowAll] = useState(false);

  const mine = startedBy.commands.filter(({ command }) => command.workflowId === workflowId);
  const saved = Object.fromEntries(mine.map((item) => [item.id, savedEdit(item.id, item.command)]));
  const commands = { ...saved, ...edits };
  const keys = Object.keys(commands);
  const key = openCommand !== null && (openCommand === NEW_COMMAND_KEY || openCommand in commands) ? openCommand : (keys[0] ?? NEW_COMMAND_KEY);
  const shown = keys.includes(key) ? keys : [...keys, key];
  const edit = commands[key] ?? newEdit(workflowId);
  const { start, draft } = edit;
  const errors = errorsByCommand[key] ?? {};
  const others = startedBy.commands.filter((item) => !(item.id in commands));

  const update = (change: (now: CommandDraft) => CommandDraft) => editCommand(key, edit, change);
  const change = (patch: Partial<CommandDraft>) => update((now) => ({ ...now, ...patch }));
  const useExisting = (item: OwnCommand) => {
    editCommand(item.id, savedEdit(item.id, item.command), (now) => ({ ...now, startsWorkflow: true, workflowId }));
    showCommand(item.id);
  };
  const isNew = key === NEW_COMMAND_KEY;
  const canAdd = !isNew || others.length > 0;

  return (
    <section className="space-y-5" aria-label="Command">
      {shown.length > 1 && (
        <div className="space-y-2">
          <h3 className="text-sm font-medium">Commands that start it</h3>
          <div className="flex flex-wrap gap-2">
            {shown.map((name) => (
              <Button
                key={name}
                type="button"
                size="sm"
                variant={name === key ? "default" : "outline"}
                aria-pressed={name === key}
                className="h-11 max-w-full md:h-8"
                onClick={() => showCommand(name)}
              >
                <span className="truncate">{commands[name]?.draft.name ? `!${commands[name].draft.name}` : "New command"}</span>
              </Button>
            ))}
          </div>
        </div>
      )}
      <FieldError>{errors.form}</FieldError>
      <div key={key} className="space-y-5">
        <NameField id={`${id}-name`} value={draft.name} placeholder="hype" error={errors.name} autoFocus={isNew && keys.length > 0} onChange={(name) => change({ name })} />
        {start.answer && !start.startsWorkflow && <p className="text-muted-foreground text-sm">It no longer gives its answer.</p>}
        <div className="space-y-1.5">
          <Label htmlFor={`${id}-others`}>Other names</Label>
          <OtherNamesInput id={`${id}-others`} value={draft.otherNames} error={errors.otherNames} onChange={(otherNames) => change({ otherNames })} />
          <p className="text-muted-foreground text-xs">Optional. These do the same.</p>
        </div>
        <WhoSection draft={draft} granted={granted} bot={bot} discord={discord} hasDiscord={bot === "ready"} twitchOnly={false} error={errors.platforms} onUpdate={update} />
        <PermissionBanner items={mine} allowed={{ granted, hasDiscord: bot === "ready" }} next={`/dashboard/workflows/${workflowId}`} />
        <div className="space-y-1.5">
          <h3 className="text-sm font-medium">Cooldown</h3>
          <CooldownField id={`${id}-cooldown`} value={draft.cooldown} onChange={(cooldown) => change({ cooldown })} />
        </div>
      </div>
      <div className="flex items-center gap-2">
        <Button type="button" variant="outline" className="h-11 flex-1 md:h-9" onClick={() => setShowAll(true)}>
          <SlidersHorizontal aria-hidden /> All settings
        </Button>
        {edit.id !== null && <CommandMenu item={{ id: edit.id, command: { names: [start.name], builtin: start.builtin, startsWorkflow: true } }} onDeleted={() => dropCommand(key)} />}
        {isNew && keys.some((name) => name !== key) && (
          <Button type="button" variant="ghost" className="h-11 md:h-9" onClick={() => dropCommand(key)}>
            Don&apos;t add it
          </Button>
        )}
      </div>
      {mine.length > 0 && !enabled && <p className="text-muted-foreground text-sm">Works once you switch this workflow on.</p>}
      {canAdd && (
        <AddCommand others={others} canMakeNew={!isNew} onNew={() => showCommand(NEW_COMMAND_KEY)} onExisting={useExisting} />
      )}
      {showAll && (
        <CommandWindow
          id={edit.id}
          draft={draft}
          bot={bot}
          discord={discord}
          values={values}
          granted={granted}
          startable={[{ id: workflowId, name: workflowName, enabled }]}
          onDone={(next) => update(() => next)}
          onClose={() => setShowAll(false)}
        />
      )}
    </section>
  );
}

type AddCommandProps = {
  /** Commands that do something else now. */
  others: OwnCommand[];
  /** False while the new one is open already. */
  canMakeNew: boolean;
  onNew(): void;
  onExisting(item: OwnCommand): void;
};

/** One more command for this workflow: a new one, or one they have. */
function AddCommand({ others, canMakeNew, onNew, onExisting }: AddCommandProps) {
  const button = (
    <Button type="button" variant="ghost" className="h-11 w-full md:h-9" onClick={others.length === 0 ? onNew : undefined}>
      <Plus aria-hidden /> {canMakeNew ? "Add another command" : "Use a command you have"}
    </Button>
  );
  if (others.length === 0) return button;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>{button}</DropdownMenuTrigger>
      <DropdownMenuContent className="max-h-80 w-(--radix-dropdown-menu-trigger-width)">
        {canMakeNew && (
          <>
            <DropdownMenuItem className="min-h-11 md:min-h-0" onSelect={onNew}>
              <Plus aria-hidden /> New command
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuLabel>Or use one you have</DropdownMenuLabel>
          </>
        )}
        {others.map((item) => (
          <DropdownMenuItem key={item.id} className="min-h-11 md:min-h-0" onSelect={() => onExisting(item)}>
            <span className="shrink-0">!{item.command.names[0]}</span>
            <span className="text-muted-foreground ml-auto truncate text-xs">{doesNow(item)}</span>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
