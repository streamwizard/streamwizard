"use client";

import { useState } from "react";
import { toast } from "sonner";
import type { UnsavedChangesDialogProps } from "@/components/shared/unsaved-changes-dialog";
import { useActionTransition } from "@/hooks/use-action-transition";
import { useBackGuard } from "@/hooks/use-back-guard";
import { useLeavingLinkGuard } from "@/hooks/use-leaving-link-guard";
import { useUnsavedChangesGuard } from "@/hooks/use-unsaved-changes-guard";
import { requestOrFail } from "@/lib/actions/guard-request";

type SaveAnswer = { success: true; botKnows?: boolean } | { success: false; error: string };

interface SettingsFormOptions<Draft> {
  /** What is saved now, straight from the page. Plain values only: it is compared as JSON. */
  saved: Draft;
  /** The server action. */
  save(draft: Draft): Promise<SaveAnswer>;
  /** The toast after a save: "Saved. ..." */
  done: string | ((saved: Draft) => string);
  /** Why this can't be saved yet, or null. Saves a trip to the server; the action checks everything itself. */
  check?(draft: Draft): string | null;
  /** After a save that worked. */
  onSaved?(): void;
}

export interface SettingsForm<Draft> {
  draft: Draft;
  change(patch: Partial<Draft>): void;
  dirty: boolean;
  pending: boolean;
  save(): void;
  /** Saves, and does this once it worked. */
  saveThen(next: () => void): void;
  /** Something else than `save` saved this draft, such as a button that also posts it. */
  isSaved(draft: Draft): void;
  reset(): void;
  /** For whatever closes the form without a link, such as a Cancel button: asks first when something isn't saved. */
  requestLeave(action: () => void): void;
  leaveDialog: UnsavedChangesDialogProps;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/**
 * The draft of one settings form: what is typed, whether it differs from what
 * is saved, and the save. Asks before unsaved work is left behind. Draw it with
 * <SettingsFormFrame>.
 */
export function useSettingsForm<Draft extends object>({ saved, save: send, done, check, onSaved }: SettingsFormOptions<Draft>): SettingsForm<Draft> {
  const [draft, setDraft] = useState(saved);
  const [base, setBase] = useState(saved);
  const [seen, setSeen] = useState(saved);
  const [pending, startTransition] = useActionTransition();
  const dirty = !same(draft, base);

  // The page brought something newer. What somebody is typing stays.
  if (!same(saved, seen)) {
    setSeen(saved);
    setBase(saved);
    if (!dirty) setDraft(saved);
  }

  const { requestLeave, dialogProps } = useUnsavedChangesGuard(dirty);
  useLeavingLinkGuard(dirty, requestLeave);
  useBackGuard(dirty, requestLeave);

  function saveThen(next?: () => void) {
    const problem = check?.(draft);
    if (problem) {
      toast.error(problem);
      return;
    }
    startTransition(async () => {
      const answer = await requestOrFail<SaveAnswer, SaveAnswer>(
        () => send(draft),
        (error) => ({ success: false, error }),
        "StreamWizard didn't answer. What you changed is still here, so check your connection and save again.",
      );
      if (!answer.success) {
        toast.error(answer.error, { duration: 10_000 });
        return;
      }
      setBase(draft);
      const told = typeof done === "string" ? done : done(draft);
      toast.success(answer.botKnows === false ? `${told} It can take up to a minute before the bot knows.` : told);
      onSaved?.();
      next?.();
    });
  }

  return {
    draft,
    change: (patch) => setDraft((current) => ({ ...current, ...patch })),
    dirty,
    pending,
    save: () => saveThen(),
    saveThen,
    isSaved: setBase,
    reset: () => setDraft(base),
    requestLeave,
    leaveDialog: dialogProps,
  };
}
