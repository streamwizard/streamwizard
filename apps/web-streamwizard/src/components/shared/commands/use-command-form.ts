"use client";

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
import { type OptionName, optionWithError } from "./command-options";

type CommandFormOptions = Pick<CommandsPageData, "values" | "startable"> & {
  /** Null makes a new one. */
  commandId: string | null;
  /** The command as it was opened. */
  start: CommandDraft;
  draft: CommandDraft;
  onDraft(change: (now: CommandDraft) => CommandDraft): void;
  onSaved(): void;
};

/** Changing and saving one command, for the window and for the panel in the workflow editor. */
export function useCommandForm({ commandId, start, draft, onDraft, values: saved, startable, onSaved }: CommandFormOptions) {
  const id = useId();
  const router = useRouter();
  const [errors, setErrors] = useState<DraftErrors>({});
  const [option, setOption] = useState<OptionName | "">("");
  const [made, setMade] = useState<string[]>([]);
  const [pending, startTransition] = useActionTransition();
  // One made here comes in with the page's own list too, once that is loaded again.
  const values: KnownValues = useMemo(() => {
    const fresh = made.filter((name) => !saved.channel.some(({ key }) => key === name));
    return { ...saved, channel: [...saved.channel, ...fresh.map((key) => ({ key, type: "number" as const }))] };
  }, [saved, made]);

  const update = (next: (now: CommandDraft) => CommandDraft) => {
    onDraft(next);
    setErrors({});
  };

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
      onSaved();
    });
  };

  return {
    id,
    draft,
    errors,
    values,
    option,
    setOption,
    pending,
    update,
    change: (patch: Partial<CommandDraft>) => update((now) => ({ ...now, ...patch })),
    save,
    addMade: (key: string) => setMade((keys) => [...keys, key]),
    title: start.name ? `!${start.name}` : "New command",
    isNew: commandId === null && !builtinOf(draft.builtin),
  };
}

export type CommandForm = ReturnType<typeof useCommandForm>;
