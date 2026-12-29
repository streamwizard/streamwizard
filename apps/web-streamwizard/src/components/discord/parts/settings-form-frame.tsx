"use client";

import type { ReactNode } from "react";
import { SaveBar } from "@repo/ui/components/discord/save-bar";
import { UnsavedChangesDialog } from "@/components/shared/unsaved-changes-dialog";
import type { SettingsForm } from "./use-settings-form";

interface SettingsFormFrameProps {
  form: Pick<SettingsForm<object>, "dirty" | "pending" | "save" | "reset" | "leaveDialog">;
  /** The bar stays in view while the page scrolls. For the one form of a page: several bars would cover each other. */
  sticky?: boolean;
  saveLabel?: string;
  /** Other buttons, on the left of the save bar. The bar is the bottom of the card then, and stays in view. */
  actions?: ReactNode;
  /** Instead of the save bar, for a form that does more than save. It draws its own buttons to save and undo. */
  bar?: ReactNode;
  children: ReactNode;
}

/** Over the padding of the card it is in, which is 4. */
export const CARD_BOTTOM = "bg-card sticky bottom-0 z-20 -mx-4 -mb-4 flex-wrap rounded-b-xl px-4 py-3";

/** Around the fields of a form from useSettingsForm(): the save bar once something changed, and the question before it is left. */
export function SettingsFormFrame({ form, sticky = false, saveLabel, actions, bar, children }: SettingsFormFrameProps) {
  return (
    <div className="space-y-4">
      {children}
      {/* This app has no bar at the bottom of a phone to stay clear of. */}
      {bar ?? (
        <SaveBar dirty={form.dirty} pending={form.pending} onSave={form.save} onReset={form.reset} saveLabel={saveLabel} sticky={sticky} actions={actions} className={actions ? CARD_BOTTOM : sticky ? "bottom-4" : undefined} />
      )}
      <UnsavedChangesDialog {...form.leaveDialog} />
    </div>
  );
}
