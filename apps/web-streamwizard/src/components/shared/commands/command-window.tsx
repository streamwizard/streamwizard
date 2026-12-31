"use client";

import { builtinOf } from "@repo/commands/builtins";
import { useRouter } from "next/navigation";
import { type FormEvent, useId, useState } from "react";
import { toast } from "sonner";
import { saveCommand } from "@/actions/commands/commands";
import { FormWindow } from "@/components/shared/form-window";
import { useActionTransition } from "@/hooks/use-action-transition";
import { shownName } from "@/lib/commands/describe";
import { type CommandDraft, type DraftErrors, fromDraft, withTypedAlias } from "@/lib/commands/draft";
import { browserTimeZone } from "@/lib/workflows/time-zone";
import type { CommandsPageData } from "@/server/commands/load";
import { AnswerField } from "./answer-field";
import { CommandExample } from "./command-example";
import { CommandOptions, type OptionName, optionWithError } from "./command-options";
import { NameField } from "./name-field";
import { WhoSection } from "./who-section";
import { WorkflowChoice } from "./workflow-choice";

type CommandWindowProps = Pick<CommandsPageData, "bot" | "discord" | "values" | "granted" | "startable"> & {
  /** Null makes a new one. */
  id: string | null;
  /** When it was last saved, for a window that saves by itself. */
  updatedAt?: string | null;
  draft: CommandDraft;
  /** In the editor of the workflow it starts: takes what was changed, and the editor saves it. Without it, the window saves by itself. */
  onDone?(draft: CommandDraft): void;
  /** The option that is open from the start. */
  openAt?: OptionName;
  onClose(): void;
};

/** Makes or changes one command. */
export function CommandWindow({ id: commandId, updatedAt, draft: start, bot, discord, values, granted, startable, onDone, openAt, onClose }: CommandWindowProps) {
  const id = useId();
  const router = useRouter();
  const [draft, setDraft] = useState(start);
  const [errors, setErrors] = useState<DraftErrors>({});
  const [pending, startTransition] = useActionTransition();

  const builtin = builtinOf(draft.builtin);
  const hasDiscord = bot === "ready" && !builtin?.twitchOnly;
  const isNew = commandId === null && !builtin;
  const name = start.name ? shownName({ names: [start.name], onTwitch: start.onTwitch }) : "New command";
  const [option, setOption] = useState<OptionName | "">(openAt ?? "");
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
    if (onDone) {
      onDone(withTypedAlias(draft));
      onClose();
      return;
    }
    startTransition(async () => {
      const { error, madeWorkflowId } = await saveCommand({ id: commandId, command, timeZone: browserTimeZone(), expectedUpdatedAt: updatedAt });
      if (error) {
        setErrors({ form: error });
        return;
      }
      if (madeWorkflowId) {
        toast.success(`${shownName(command)} is saved. Now pick what happens, and switch the workflow on.`);
        router.push(`/dashboard/workflows/${madeWorkflowId}`);
        return;
      }
      const isWaiting = startable.some((workflow) => workflow.id === command.workflowId && !workflow.enabled);
      const works = isWaiting ? "It works once the workflow is on." : "Chat can use it now.";
      toast.success(`${shownName(command)} is saved. ${command.enabled ? works : "It's still off."}`);
      onClose();
    });
  };

  const description = builtin
    ? builtin.description
    : draft.startsWorkflow
      ? `Somebody types it, your workflow starts.${start.answer && " It no longer gives its answer."}`
      : "Somebody types it, the bot answers.";
  // One the bot does by itself says how it went.
  const hasText = !draft.startsWorkflow && !builtin?.does;

  return (
    <FormWindow
      title={name}
      description={description}
      isChanged={draft !== start}
      error={errors.form}
      submitLabel={onDone ? "Done" : isNew ? "Make command" : "Save"}
      pending={pending}
      onSubmit={save}
      onClose={onClose}
      className="sm:max-w-4xl"
    >
      <div className="grid grid-cols-1 gap-6 md:grid-cols-[minmax(0,1fr)_19rem] md:grid-rows-[auto_1fr] md:gap-x-0">
        <div className="space-y-6 md:px-6 md:pt-6">
          <NameField id={`${id}-name`} mark={draft.onTwitch ? "!" : "/"} value={draft.name} placeholder={draft.startsWorkflow ? "hype" : "socials"} error={errors.name} autoFocus={isNew} onChange={(name) => change({ name })} />
          {!builtin && !onDone && <WorkflowChoice id={id} draft={draft} startable={startable} error={errors.workflowId} onChange={change} />}
          {hasText && (
            <AnswerField id={`${id}-answer`} draft={draft} values={values} warnAboutLink={hasDiscord && draft.onDiscord} error={errors.answer} onChange={(answer) => change({ answer })} />
          )}
        </div>
        <CommandExample draft={draft} hasDiscord={hasDiscord} workflow={startable.find((workflow) => workflow.id === draft.workflowId)} />
        <div className="space-y-6 md:px-6 md:pb-6">
          <WhoSection draft={draft} granted={granted} bot={bot} discord={discord} hasDiscord={hasDiscord} twitchOnly={builtin?.twitchOnly === true} error={errors.platforms} onUpdate={update} />
          <CommandOptions
            id={id}
            draft={draft}
            errors={errors}
            hasDiscord={hasDiscord}
            opened={option}
            onOpen={setOption}
            onChange={change}
            onUpdate={update}
          />
        </div>
      </div>
    </FormWindow>
  );
}
