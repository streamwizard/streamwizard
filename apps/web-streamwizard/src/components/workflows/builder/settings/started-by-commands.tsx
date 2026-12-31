"use client";

import { Button, Label, Separator } from "@repo/ui";
import { answersCommand } from "@repo/workflows/catalog/command";
import { SlidersHorizontal } from "lucide-react";
import { type ComponentProps, useId, useState } from "react";
import { AliasesInput } from "@/components/shared/commands/aliases-input";
import { CommandMenu } from "@/components/shared/commands/command-menu";
import { CommandWindow } from "@/components/shared/commands/command-window";
import { FieldError } from "@/components/shared/commands/field-error";
import { NameField } from "@/components/shared/commands/name-field";
import { PermissionBanner } from "@/components/shared/commands/permission-banner";
import { OptionPicker } from "@/components/shared/fields/option-picker";
import { typedName } from "@/lib/commands/describe";
import type { CommandDraft } from "@/lib/commands/draft";
import { NEW_COMMAND_KEY, newEdit, savedEdit } from "@/lib/workflows/command-edits";
import { useWorkflowBuilderStore } from "@/stores/workflow-builder-store";
import { useBuilderOptions } from "../builder-options";
import { useBuilderStatus } from "../builder-status";
import { AddAnswer } from "./add-answer";
import { CommandCooldown } from "./command-cooldown";
import { CommandWho } from "./command-who";

/** From edge to edge of the panel. */
const Line = () => <Separator className="-mx-4 w-auto!" />;

/** The command that starts this workflow, as settings of the trigger "Someone uses my command". Save saves it along with the workflow. */
export function StartedByCommands() {
  const id = useId();
  const { startedBy, discord, values } = useBuilderOptions();
  const { workflowId, bot, granted } = startedBy;
  const { enabled } = useBuilderStatus();
  const workflowName = useWorkflowBuilderStore((s) => s.name);
  const answers = useWorkflowBuilderStore((s) => answersCommand(s.definition));
  const edits = useWorkflowBuilderStore((s) => s.commandEdits);
  const openCommand = useWorkflowBuilderStore((s) => s.openCommand);
  const errorsByCommand = useWorkflowBuilderStore((s) => s.commandErrors);
  const { showCommand, editCommand, dropCommand } = useWorkflowBuilderStore.getState();
  // The window with all settings, open at one of them or not.
  const [allSettings, setAllSettings] = useState<{ at?: ComponentProps<typeof CommandWindow>["openAt"] } | null>(null);

  const saved = Object.fromEntries(startedBy.commands.map((item) => [item.id, savedEdit(item.id, item.command, item.updatedAt)]));
  const commands = { ...saved, ...edits };
  const keys = Object.keys(commands);
  const key = openCommand !== null && openCommand in commands ? openCommand : (keys[0] ?? NEW_COMMAND_KEY);
  const edit = commands[key] ?? newEdit(workflowId);
  const { start, draft } = edit;
  const errors = errorsByCommand[key] ?? {};

  const update = (change: (now: CommandDraft) => CommandDraft) => editCommand(key, edit, change);
  const change = (patch: Partial<CommandDraft>) => update((now) => ({ ...now, ...patch }));

  return (
    <>
      {/* The Commands page can let more than one start the same workflow. */}
      {keys.length > 1 && (
        <div className="space-y-1.5">
          <Label htmlFor={`${id}-which`}>{keys.length} commands start this. Change</Label>
          <OptionPicker id={`${id}-which`} className="h-11 md:h-9" value={key} options={keys.map((name) => ({ value: name, label: `!${commands[name]?.draft.name}` }))} onChange={showCommand} />
        </div>
      )}
      <FieldError>{errors.form}</FieldError>
      <NameField id={`${id}-name`} mark={draft.onTwitch ? "!" : "/"} value={draft.name} placeholder="hype" error={errors.name} autoFocus={false} onChange={(name) => change({ name })} />
      {edit.id === null && !draft.name && <p className="text-muted-foreground -mt-3 text-xs">What people type. Without one, nothing starts this workflow.</p>}
      <div className="space-y-1.5">
        <Label htmlFor={`${id}-aliases`}>
          Aliases <span className="text-muted-foreground font-normal">(optional)</span>
        </Label>
        <p className="text-muted-foreground text-xs">Other words that do the same{bot === "ready" && ", in Twitch chat only"}.</p>
        <AliasesInput key={key} id={`${id}-aliases`} draft={draft} error={errors.aliases} onUpdate={update} />
      </div>
      <Line />
      <CommandWho saved={start} draft={draft} error={errors.platforms} onUpdate={update} />
      {bot === "ready" && draft.onDiscord && !answers && <AddAnswer commandName={typedName(draft.name) || "command"} />}
      <PermissionBanner items={startedBy.commands} allowed={{ granted, hasDiscord: bot === "ready" }} next={`/dashboard/workflows/${workflowId}`} />
      <Line />
      <CommandCooldown value={draft.cooldown} onChange={(cooldown) => change({ cooldown })} onOther={() => setAllSettings({ at: "cooldown" })} />
      <Line />
      <div className="flex items-center gap-2">
        <Button type="button" variant="outline" className="h-11 flex-1 md:h-9" onClick={() => setAllSettings({})}>
          <SlidersHorizontal aria-hidden /> All settings
        </Button>
        {edit.id !== null && <CommandMenu item={{ id: edit.id, command: { names: [start.name], onTwitch: start.onTwitch, builtin: start.builtin, startsWorkflow: true, workflowId } }} onDeleted={() => dropCommand(key)} />}
      </div>
      <Line />
      {allSettings && (
        <CommandWindow
          id={edit.id}
          draft={draft}
          bot={bot}
          discord={discord}
          values={values}
          granted={granted}
          startable={[{ id: workflowId, name: workflowName, enabled, answers }]}
          openAt={allSettings.at}
          onDone={(next) => update(() => next)}
          onClose={() => setAllSettings(null)}
        />
      )}
    </>
  );
}
