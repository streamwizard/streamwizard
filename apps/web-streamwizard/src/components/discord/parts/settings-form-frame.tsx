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
  children: ReactNode;
}

/** Around the fields of a form from useSettingsForm(): the save bar once something changed, and the question before it is left. */
export function SettingsFormFrame({ form, sticky = false, saveLabel, children }: SettingsFormFrameProps) {
  return (
    <div className="space-y-4">
      {children}
      {/* This app has no bar at the bottom of a phone to stay clear of. */}
      <SaveBar dirty={form.dirty} pending={form.pending} onSave={form.save} onReset={form.reset} saveLabel={saveLabel} sticky={sticky} className={sticky ? "bottom-4" : undefined} />
      <UnsavedChangesDialog {...form.leaveDialog} />
    </div>
  );
}
