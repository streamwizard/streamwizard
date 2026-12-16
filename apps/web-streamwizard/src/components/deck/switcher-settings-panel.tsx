"use client";

import { useEffect, useRef } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { toast } from "sonner";
import { PlaceSettings, type PresetValue } from "@repo/obs-web";
import { upsertAutoSwitcherConfig } from "@/actions/irl/auto-switcher";
import type { AutoSwitcherConfigRow } from "@repo/supabase/queries/irl/auto-switcher";
import { autoSwitcherFormSchema, defaultsFrom, type AutoSwitcherFormValues } from "@repo/schemas/auto-switcher/form";
import { useAutoSwitcherStatus } from "@/hooks/obs/use-auto-switcher-status";
import { SwitcherStatusStrip } from "@/components/shared/obs/switcher-status-strip";
import { SettingSection } from "@repo/obs-web/setting-row";

// Place-only slice of the dashboard's AutoSwitcherForm. Same schema, same
// server action, same defaults: every other field round-trips untouched, so
// scenes, chat notices and auto-stop stay a dashboard job.

/** What the deck's sticky save bar needs to know. Primitives only, so the effect that reports it can't loop. */
export interface SaveBarState {
  dirty: boolean;
  submitting: boolean;
  hasErrors: boolean;
}

export interface SaveBarActions {
  save: () => void;
  discard: () => void;
}

interface SwitcherSettingsPanelProps {
  config: AutoSwitcherConfigRow | null;
  canInteract: boolean;
  onSaved: (row: AutoSwitcherConfigRow) => void;
  onSaveBarChange: (state: SaveBarState) => void;
  actionsRef: React.MutableRefObject<SaveBarActions | null>;
}

export function SwitcherSettingsPanel({
  config,
  canInteract,
  onSaved,
  onSaveBarChange,
  actionsRef,
}: SwitcherSettingsPanelProps) {
  const form = useForm<AutoSwitcherFormValues>({
    resolver: zodResolver(autoSwitcherFormSchema),
    defaultValues: defaultsFrom(config),
  });
  const { status } = useAutoSwitcherStatus();
  const containerRef = useRef<HTMLDivElement>(null);

  const values = form.watch();
  const errors = form.formState.errors;
  const { isDirty, isSubmitting } = form.formState;
  const hasErrors = Object.keys(errors).length > 0;
  // Errors on fields this panel doesn't render (scenes, warning source) can only
  // come from settings made on the dashboard, so say where to go fix them.
  const hasHiddenErrors = Object.keys(errors).some((key) => key !== "preset" && key !== "custom_settings");

  // Report save-bar state up to the deck shell, which renders the bar above the
  // tab bar. Only primitives in the dep list, so this can't feed back into itself.
  useEffect(() => {
    onSaveBarChange({ dirty: isDirty, submitting: isSubmitting, hasErrors });
  }, [isDirty, isSubmitting, hasErrors, onSaveBarChange]);

  async function submit() {
    await form.handleSubmit(onValid, onInvalid)();
  }

  function onInvalid() {
    // Custom rows aren't focusable inputs, so RHF's shouldFocusError can't land
    // on them. Scroll the first flagged field into view ourselves.
    const first = containerRef.current?.querySelector("[data-invalid='true']");
    first?.scrollIntoView({ behavior: "smooth", block: "center" });
  }

  async function onValid(formValues: AutoSwitcherFormValues) {
    const saving = upsertAutoSwitcherConfig(formValues).then((result) => {
      if (!result.ok) throw new Error(result.error);
      if (result.data) onSaved(result.data);
      // Reset to the saved values so the form stops reading as dirty.
      form.reset(defaultsFrom(result.data ?? null));
      return result;
    });
    toast.promise(saving, {
      loading: "Saving…",
      success: "Saved. The switcher picks this up within a second.",
      error: (err: Error) => err.message || "Could not save your settings",
    });
    // Await so isSubmitting (and the save bar's spinner) tracks the round-trip.
    // The toast already surfaced any failure.
    await saving.catch(() => undefined);
  }

  // Refs, not state: the deck shell reads these when the user taps Save/Discard.
  // Re-published every render so the closures never go stale.
  useEffect(() => {
    actionsRef.current = {
      save: () => void submit(),
      discard: () => form.reset(defaultsFrom(config)),
    };
  });

  function setPreset(next: PresetValue) {
    form.setValue("preset", next.preset, { shouldDirty: true });
    form.setValue("custom_settings", next.custom_settings, { shouldDirty: true });
  }

  return (
    <div ref={containerRef} className="space-y-5">
      <SwitcherStatusStrip status={status} enabled={config?.enabled ?? false} />

      <SettingSection title="Where are you streaming?" description="Scenes and everything else stay on the dashboard.">
        <PlaceSettings
          value={{ preset: values.preset, custom_settings: values.custom_settings }}
          disabled={!canInteract}
          onChange={setPreset}
        />
      </SettingSection>

      {hasHiddenErrors ? (
        <p className="px-1 text-xs text-destructive" data-invalid="true">
          Your switcher setup is missing something (a scene, most likely). Open the auto switcher tab on the dashboard to finish
          it, then this saves fine.
        </p>
      ) : null}
    </div>
  );
}
