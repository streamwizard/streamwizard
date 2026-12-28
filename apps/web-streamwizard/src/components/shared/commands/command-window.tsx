"use client";

import { Button, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@repo/ui";
import { builtinOf } from "@repo/commands/builtins";
import { useState } from "react";
import type { CommandDraft } from "@/lib/commands/draft";
import type { CommandsPageData } from "@/server/commands/load";
import { AnswerField } from "./answer-field";
import { CommandExample } from "./command-example";
import { CommandRules } from "./command-rules";
import { FieldError } from "./field-error";
import { NameField } from "./name-field";
import { useCommandForm } from "./use-command-form";
import { WorkflowChoice } from "./workflow-choice";

type CommandWindowProps = Pick<CommandsPageData, "bot" | "discord" | "values" | "granted" | "startable"> & {
  /** Null makes a new one. */
  id: string | null;
  draft: CommandDraft;
  onClose(): void;
};

/** Makes or changes one command, on the Commands page. */
export function CommandWindow({ id: commandId, draft: start, bot, discord, values: saved, granted, startable, onClose }: CommandWindowProps) {
  const [draft, setDraft] = useState(start);
  const form = useCommandForm({ commandId, start, draft, onDraft: setDraft, values: saved, startable, onSaved: onClose });
  const { id, errors, values, pending, change } = form;
  const builtin = builtinOf(draft.builtin);
  const hasDiscord = bot === "ready" && !builtin?.twitchOnly;

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        // Only the middle scrolls, so the name and the save button stay in view.
        className={`flex max-h-[calc(100dvh-2rem)] flex-col gap-0 overflow-clip p-0 ${builtin?.fixedAnswer ? "sm:max-w-xl" : "sm:max-w-4xl"}`}
        // A click beside the window doesn't throw away what was typed.
        onInteractOutside={(event) => draft !== start && event.preventDefault()}
      >
        <DialogHeader className="border-b p-4 text-left sm:px-6">
          <DialogTitle className="pr-6 leading-snug [overflow-wrap:anywhere]">{form.title}</DialogTitle>
          <DialogDescription>{builtin ? builtin.description : draft.startsWorkflow ? `Somebody types it, your workflow starts.${start.answer && " It no longer gives its answer."}` : "Somebody types it, the bot answers."}</DialogDescription>
        </DialogHeader>
        <form onSubmit={form.save} className="flex min-h-0 flex-1 flex-col">
          <div className="relative min-h-0 flex-1 overflow-y-auto p-4 md:p-0">
            <div className={`grid grid-cols-1 gap-6 ${builtin?.fixedAnswer ? "" : "md:grid-cols-[minmax(0,1fr)_19rem] md:grid-rows-[auto_1fr] md:gap-x-0"}`}>
              <div className="space-y-6 md:px-6 md:pt-6">
                <NameField form={form} />
                {!builtin && <WorkflowChoice id={id} draft={draft} startable={startable} error={errors.workflowId} onChange={change} />}
                {builtin?.fixedAnswer && <CmdHelp name={draft.name} />}
                {!builtin?.fixedAnswer && !draft.startsWorkflow && (
                  <AnswerField id={`${id}-answer`} draft={draft} values={values} warnAboutLink={hasDiscord && draft.onDiscord} error={errors.answer} onChange={(answer) => change({ answer })} />
                )}
              </div>
              {!builtin?.fixedAnswer && <CommandExample draft={draft} hasDiscord={hasDiscord} workflowName={startable.find((workflow) => workflow.id === draft.workflowId)?.name} />}
              <div className="space-y-6 md:px-6 md:pb-6">
                <CommandRules form={form} bot={bot} discord={discord} granted={granted} />
              </div>
            </div>
          </div>
          <div className="space-y-3 border-t p-4 sm:px-6">
            <FieldError>{errors.form}</FieldError>
            <DialogFooter className="flex-row justify-end">
              <Button type="button" variant="ghost" className="h-11 md:h-9" onClick={onClose}>
                Cancel
              </Button>
              <Button type="submit" className="h-11 md:h-9" disabled={pending}>
                {pending ? "Saving…" : form.isNew ? "Make command" : "Save"}
              </Button>
            </DialogFooter>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** What !cmd takes, because the bot picks its words itself. */
function CmdHelp({ name }: { name: string }) {
  const command = `!${name.replace(/^[!/]+/, "") || "cmd"}`;
  return (
    <div className="space-y-1 text-sm">
      <p>Your moderators type this in chat:</p>
      <p className="text-muted-foreground">{command} add !name what it says</p>
      <p className="text-muted-foreground">{command} edit !name what it says</p>
      <p className="text-muted-foreground">{command} remove !name</p>
    </div>
  );
}
