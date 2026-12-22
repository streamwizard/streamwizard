"use client";

import { useEffect } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { toast } from "sonner";
import type { Scene } from "@repo/obs-web";
import { FrozenTime, PlaceCards, type PresetValue } from "@repo/obs-web/auto-switcher-place";
import { saveAutoSwitcherPreset } from "@/actions/irl/auto-switcher";
import type { AutoSwitcherConfigRow } from "@repo/supabase/queries/irl/auto-switcher";
import {
  autoSwitcherPresetFormSchema,
  defaultsFrom,
  presetDefaultsFrom,
  type AutoSwitcherPresetFormValues,
} from "@repo/schemas/auto-switcher/form";
import { SwitcherStatusStrip } from "@/components/shared/obs/switcher-status-strip";
import { useSwitcherStatus } from "@/hooks/obs/switcher-status-context";
import { SettingSection } from "@repo/obs-web/setting-row";

// Place-only slice of the dashboard's AutoSwitcherForm. It saves only the place
// and its values (saveAutoSwitcherPreset), so an open deck never puts back old
// scenes, chat notices or the pin; those stay a dashboard job.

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
  /** OBS's scenes and the scene on air, for the status strip without a frame. */
  scenes: Scene[];
  currentScene: string | null;
  canInteract: boolean;
  onSaved: (row: AutoSwitcherConfigRow) => void;
  onSaveBarChange: (state: SaveBarState) => void;
  actionsRef: React.MutableRefObject<SaveBarActions | null>;
}

export function SwitcherSettingsPanel({
  config,
  scenes,
  currentScene,
  canInteract,
  onSaved,
  onSaveBarChange,
  actionsRef,
}: SwitcherSettingsPanelProps) {
  const { status, connected } = useSwitcherStatus();
  const form = useForm<AutoSwitcherPresetFormValues>({
    resolver: zodResolver(autoSwitcherPresetFormSchema),
    defaultValues: presetDefaultsFrom(config),
  });

  const values = form.watch();
  const { isDirty, isSubmitting } = form.formState;
  const hasErrors = Object.keys(form.formState.errors).length > 0;

  // Report save-bar state up to the deck shell, which renders the bar above the
  // tab bar. Only primitives in the dep list, so this can't feed back into itself.
  useEffect(() => {
    onSaveBarChange({ dirty: isDirty, submitting: isSubmitting, hasErrors });
  }, [isDirty, isSubmitting, hasErrors, onSaveBarChange]);

  async function submit() {
    await form.handleSubmit(onValid, (errors) => {
      toast.error(errors.custom_settings?.message ?? "Some values are not valid. Pick a place to start again.");
    })();
  }

  async function onValid(formValues: AutoSwitcherPresetFormValues) {
    const saving = saveAutoSwitcherPreset(formValues).then((result) => {
      if (!result.ok) throw new Error(result.error);
      if (result.data) onSaved(result.data);
      // Reset to the saved values so the form stops reading as dirty.
      form.reset(presetDefaultsFrom(result.data ?? null));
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
      discard: () => form.reset(presetDefaultsFrom(config)),
    };
  });

  const presetValue: PresetValue = { preset: values.preset, custom_settings: values.custom_settings };

  function setPreset(next: PresetValue) {
    form.setValue("preset", next.preset, { shouldDirty: true });
    form.setValue("custom_settings", next.custom_settings, { shouldDirty: true });
  }

  return (
    <div className="space-y-5">
      <SwitcherStatusStrip
        status={status}
        socketConnected={connected}
        enabled={config?.enabled ?? false}
        saved={{ ...config, ...defaultsFrom(config) }}
        scenes={scenes}
        currentScene={currentScene}
      />

      <SettingSection title="Where are you streaming?" description="Scenes and everything else stay on the dashboard.">
        <PlaceCards value={presetValue} compact disabled={!canInteract} onChange={setPreset} />
        <FrozenTime value={presetValue} disabled={!canInteract} onChange={setPreset} />
      </SettingSection>
    </div>
  );
}
