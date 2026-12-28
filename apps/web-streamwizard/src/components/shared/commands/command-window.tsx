"use client";

import { Button, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, InputGroup, InputGroupAddon, InputGroupInput, Label } from "@repo/ui";
import { builtinOf } from "@repo/commands/builtins";
import type { KnownValues } from "@repo/workflows/definition/saved-values";
import { useRouter } from "next/navigation";
import { type FormEvent, useId, useMemo, useState } from "react";
import { toast } from "sonner";
import { saveCommand } from "@/actions/commands/commands";
import { useActionTransition } from "@/hooks/use-action-transition";
import { type CommandDraft, type DraftErrors, fromDraft } from "@/lib/commands/draft";
import { browserTimeZone } from "@/lib/workflows/time-zone";
import type { CommandsPageData } from "@/server/commands/load";
import { AnswerField } from "./answer-field";
import { CommandExample } from "./command-example";
import { CommandOptions, type OptionName, optionWithError } from "./command-options";
import { FieldError } from "./field-error";
import { WhoSection } from "./who-section";
import { WorkflowChoice } from "./workflow-choice";

type CommandWindowProps = Pick<CommandsPageData, "bot" | "discord" | "values" | "granted" | "startable"> & {
  /** Null makes a new one. */
  id: string | null;
  draft: CommandDraft;
  /** Opened in the workflow it starts, so there is nothing to pick about that. */
  isInWorkflow?: boolean;
  onClose(): void;
};

/** Makes or changes one command. */
export function CommandWindow({ id: commandId, draft: start, bot, discord, values: saved, granted, startable, isInWorkflow = false, onClose }: CommandWindowProps) {
  const id = useId();
  const router = useRouter();
  const [draft, setDraft] = useState(start);
  const [errors, setErrors] = useState<DraftErrors>({});
  const [made, setMade] = useState<string[]>([]);
  const [pending, startTransition] = useActionTransition();
  // One made here comes in with the page's own list too, once that is loaded again.
  const values: KnownValues = useMemo(() => {
    const fresh = made.filter((name) => !saved.channel.some(({ key }) => key === name));
    return { ...saved, channel: [...saved.channel, ...fresh.map((key) => ({ key, type: "number" as const }))] };
  }, [saved, made]);

  const builtin = builtinOf(draft.builtin);
  const hasDiscord = bot === "ready" && !builtin?.twitchOnly;
  const isNew = commandId === null && !builtin;
  const name = start.name ? `!${start.name}` : "New command";
  const [option, setOption] = useState<OptionName | "">("");
  const update = (next: (now: CommandDraft) => CommandDraft) => {
    setDraft(next);
    setErrors({});
  };
  const change = (patch: Partial<CommandDraft>) => update((now) => ({ ...now, ...patch }));

  const save = (event: FormEvent) => {
    event.preventDefault();
    const { command, errors: found } = fromDraft(draft);
    if (!command) {
      setErrors(found);
      setOption((now) => optionWithError(found) ?? now);
      const wrong = ([["name", "name"], ["workflowId", "workflow"], ["answer", "answer"]] as const).find(([field]) => found[field]);
      if (wrong) document.getElementById(`${id}-${wrong[1]}`)?.focus();
      return;
    }
    startTransition(async () => {
      const { error, madeWorkflowId } = await saveCommand({ id: commandId, command, timeZone: browserTimeZone() });
      if (error) {
        setErrors({ form: error });
        return;
      }
      if (madeWorkflowId) {
        toast.success(`!${command.names[0]} is saved. Now pick what happens, and switch the workflow on.`);
        router.push(`/dashboard/workflows/${madeWorkflowId}`);
        return;
      }
      const isWaiting = startable.some((workflow) => workflow.id === command.workflowId && !workflow.enabled);
      const works = isWaiting ? "It works once the workflow is on." : "Chat can use it within a minute.";
      toast.success(`!${command.names[0]} is saved. ${command.enabled ? works : "It's still off."}`);
      onClose();
    });
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        // Only the middle scrolls, so the name and the save button stay in view.
        className={`flex max-h-[calc(100dvh-2rem)] flex-col gap-0 overflow-clip p-0 ${builtin?.fixedAnswer ? "sm:max-w-xl" : "sm:max-w-4xl"}`}
        // A click beside the window doesn't throw away what was typed.
        onInteractOutside={(event) => draft !== start && event.preventDefault()}
      >
        <DialogHeader className="border-b p-4 text-left sm:px-6">
          <DialogTitle className="pr-6 leading-snug [overflow-wrap:anywhere]">{name}</DialogTitle>
          <DialogDescription>{builtin ? builtin.description : draft.startsWorkflow ? `Somebody types it, your workflow starts.${start.answer && " It no longer gives its answer."}` : "Somebody types it, the bot answers."}</DialogDescription>
        </DialogHeader>
        <form onSubmit={save} className="flex min-h-0 flex-1 flex-col">
          <div className="relative min-h-0 flex-1 overflow-y-auto p-4 md:p-0">
            <div className={`grid grid-cols-1 gap-6 ${builtin?.fixedAnswer ? "" : "md:grid-cols-[minmax(0,1fr)_19rem] md:grid-rows-[auto_1fr] md:gap-x-0"}`}>
              <div className="space-y-6 md:px-6 md:pt-6">
                <div className="space-y-1.5">
                  <Label htmlFor={`${id}-name`}>Command</Label>
                  <InputGroup className="h-11 md:h-9">
                    <InputGroupAddon aria-hidden>!</InputGroupAddon>
                    <InputGroupInput
                      id={`${id}-name`}
                      value={draft.name}
                      placeholder="socials"
                      autoComplete="off"
                      autoCapitalize="none"
                      autoFocus={isNew}
                      aria-invalid={errors.name !== undefined}
                      aria-describedby={errors.name && `${id}-name-error`}
                      // The "!" is in front of the box already.
                      onChange={(e) => change({ name: e.target.value.replace(/^[!/]+/, "") })}
                    />
                  </InputGroup>
                  <FieldError id={`${id}-name-error`}>{errors.name}</FieldError>
                </div>
                {!builtin && !isInWorkflow && <WorkflowChoice id={id} draft={draft} startable={startable} error={errors.workflowId} onChange={change} />}
                {builtin?.fixedAnswer && <CmdHelp name={draft.name} />}
                {!builtin?.fixedAnswer && !draft.startsWorkflow && (
                  <AnswerField id={`${id}-answer`} draft={draft} values={values} warnAboutLink={hasDiscord && draft.onDiscord} error={errors.answer} onChange={(answer) => change({ answer })} />
                )}
              </div>
              {!builtin?.fixedAnswer && <CommandExample draft={draft} hasDiscord={hasDiscord} workflowName={startable.find((workflow) => workflow.id === draft.workflowId)?.name} />}
              <div className="space-y-6 md:px-6 md:pb-6">
                <WhoSection draft={draft} granted={granted} bot={bot} discord={discord} hasDiscord={hasDiscord} twitchOnly={builtin?.twitchOnly === true} error={errors.platforms} onUpdate={update} />
                <CommandOptions
                  id={id}
                  draft={draft}
                  errors={errors}
                  values={values}
                  hasDiscord={hasDiscord}
                  opened={option}
                  onOpen={setOption}
                  onChange={change}
                  onUpdate={update}
                  onNewValue={(key) => setMade((keys) => [...keys, key])}
                />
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
                {pending ? "Saving…" : isNew ? "Make command" : "Save"}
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
