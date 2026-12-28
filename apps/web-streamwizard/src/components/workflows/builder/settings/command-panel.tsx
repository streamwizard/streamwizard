"use client";

import { Button } from "@repo/ui";
import { ArrowLeft } from "lucide-react";
import { CommandRules } from "@/components/shared/commands/command-rules";
import { FieldError } from "@/components/shared/commands/field-error";
import { NameField } from "@/components/shared/commands/name-field";
import { useCommandForm } from "@/components/shared/commands/use-command-form";
import { type EditingCommand, useWorkflowBuilderStore } from "@/stores/workflow-builder-store";
import { useBuilderOptions } from "../builder-options";
import { useBuilderStatus } from "../builder-status";

/** A command that starts this workflow, in the side panel in place of the trigger's settings. */
export function CommandPanel({ editing }: { editing: EditingCommand }) {
  const { startedBy, discord, values } = useBuilderOptions();
  const { enabled } = useBuilderStatus();
  const workflowName = useWorkflowBuilderStore((s) => s.name);
  const editCommand = useWorkflowBuilderStore((s) => s.editCommand);
  const { id: commandId, start, draft } = editing;

  /** The one that is open now, unless that is another one: a save can come back late. */
  const current = () => {
    const { editingCommand } = useWorkflowBuilderStore.getState();
    return editingCommand?.start === start ? editingCommand : null;
  };
  const form = useCommandForm({
    commandId,
    start,
    draft,
    onDraft: (change) => {
      const now = current();
      if (now) editCommand({ ...now, draft: change(now.draft) });
    },
    values,
    startable: [{ id: startedBy.workflowId, name: workflowName, enabled }],
    onSaved: () => current() && editCommand(null),
  });
  const close = () => editCommand(null);

  return (
    <aside className="bg-card flex h-full w-full flex-col border-l md:w-[360px]" aria-label={form.title}>
      <Button type="button" variant="ghost" size="sm" className="text-muted-foreground m-2 mb-0 self-start" onClick={close}>
        <ArrowLeft className="h-4 w-4" /> Back
      </Button>
      <div className="border-b p-4 pt-2">
        <h2 className="font-medium [overflow-wrap:anywhere]">{form.title}</h2>
        <p className="text-muted-foreground text-xs">Somebody types it, this workflow starts.{start.answer && " It no longer gives its answer."}</p>
      </div>
      <form onSubmit={form.save} className="flex min-h-0 flex-1 flex-col">
        <div className="relative flex-1 space-y-6 overflow-y-auto p-4">
          <NameField form={form} />
          <CommandRules form={form} bot={startedBy.bot} discord={discord} granted={startedBy.granted} />
        </div>
        <div className="space-y-2 border-t p-4">
          <FieldError>{form.errors.form}</FieldError>
          <div className="grid grid-cols-2 gap-2">
            <Button type="button" variant="outline" className="h-11 md:h-9" onClick={close}>
              Cancel
            </Button>
            <Button type="submit" className="h-11 md:h-9" disabled={form.pending}>
              {form.pending ? "Saving…" : form.isNew ? "Make command" : "Save command"}
            </Button>
          </div>
        </div>
      </form>
    </aside>
  );
}
