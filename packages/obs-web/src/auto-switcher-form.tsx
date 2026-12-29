"use client";

import { useEffect, useRef, useState, type RefObject } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { toast } from "sonner";
import type { AutoSwitcherStatus } from "@repo/schemas/auto-switcher/auto-switcher";
import {
  autoSwitcherFormSchema,
  defaultsFrom,
  type AutoSwitcherConfigRowLike,
  type AutoSwitcherFormValues,
} from "@repo/schemas/auto-switcher/form";
import type { AutoSwitcherSettings } from "@repo/schemas/auto-switcher/settings";
import { Button, Collapsible, CollapsibleContent, CollapsibleTrigger, Form } from "@repo/ui";
import { ChevronDown } from "lucide-react";
import { AllSettingsRows } from "./auto-switcher-all-values";
import { MoreOptions } from "./auto-switcher-options";
import type { HoldActions, HoldResult } from "./auto-switcher-override-controls";
import { FrozenTime, PlaceCards, type PresetValue } from "./auto-switcher-place";
import { ScenesCard } from "./auto-switcher-scenes";
import { StatusBlock } from "./auto-switcher-status-block";
import { SettingCard } from "./setting-row";
import type { Camera } from "./auto-switcher-view";
import type { Scene, SceneItem } from "./use-obs-websocket";

export interface AutoSwitcherFormProps extends HoldActions {
  initialConfig: AutoSwitcherConfigRowLike | null;
  scenes: Scene[];
  sceneItems: Record<string, SceneItem[]>;
  /** The streamer's stream keys, for "Only watch one camera". */
  cameras: readonly Camera[];
  obsConnected: boolean;
  /**
   * Server action that persists the form. The dashboard saves for the
   * signed-in streamer, web-admin saves for the instance's owner. Same form,
   * different scope.
   */
  onSave: (values: AutoSwitcherFormValues) => Promise<HoldResult>;
  /**
   * A save, hold or release stored a new row. Keep it above anything that
   * unmounts this form (a tab), and pass it back as initialConfig.
   */
  onSaved?: (row: AutoSwitcherConfigRowLike) => void;
  /** The live status; leave it out where there is none (web-admin): no "on air", hold from the saved row. */
  status?: AutoSwitcherStatus | null;
  /** Whether the status socket is connected. */
  statusConnected?: boolean;
  /** OBS's program scene name, for "on air" when the status names no scene. */
  currentScene?: string | null;
  /** Switches the program scene over the page's OBS connection ("Go back"). */
  onSwitchScene?: (sceneName: string) => Promise<void>;
}

export function AutoSwitcherForm({
  initialConfig,
  scenes,
  sceneItems,
  cameras,
  obsConnected,
  onSave,
  onSaved,
  status,
  statusConnected,
  currentScene,
  onSwitchScene,
  onHold,
  onRelease,
}: AutoSwitcherFormProps) {
  const form = useForm<AutoSwitcherFormValues>({
    resolver: zodResolver(autoSwitcherFormSchema),
    defaultValues: defaultsFrom(initialConfig),
    // Most fields here are custom controls; the save bar focuses the first marked one.
    shouldFocusError: false,
  });
  const formRef = useRef<HTMLFormElement>(null);
  const titleRef = useRef<HTMLParagraphElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
  // The row as last saved: what the status block shows and the switcher runs with.
  const [savedRow, setSavedRow] = useState(initialConfig);
  const rowChanged = (row: AutoSwitcherConfigRowLike) => {
    setSavedRow(row);
    onSaved?.(row);
  };
  const [allOpen, setAllOpen] = useState(false);
  const [focusRequest, setFocusRequest] = useState(0);
  const enabled = form.watch("enabled");
  const presetValue: PresetValue = { preset: form.watch("preset"), custom_settings: form.watch("custom_settings") };
  const { isDirty, isSubmitting, errors } = form.formState;
  const hasErrors = Object.keys(errors).length > 0;
  const showBar = isDirty || hasErrors;
  const lift = useBottomLift(barRef, showBar);

  // After a failed save, once the marked fields (and the sections holding them) have rendered.
  useEffect(() => {
    if (!focusRequest) return;
    const first = formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"], [data-invalid="true"]');
    first?.focus();
    first?.scrollIntoView({ block: "center" });
  }, [focusRequest]);

  async function onSubmit(values: AutoSwitcherFormValues) {
    // Names are display-only (uuids drive OBS). Refresh them from the live
    // scene list so a renamed scene shows its current name everywhere.
    const synced = { ...values };
    if (scenes.length > 0) {
      const nameOf = (uuid: string | null) => scenes.find((s) => s.sceneUuid === uuid)?.sceneName ?? null;
      synced.live_scenes = synced.live_scenes.map((s) => ({ ...s, name: nameOf(s.uuid) ?? s.name }));
      synced.scene_degraded_name = nameOf(synced.scene_degraded_uuid) ?? synced.scene_degraded_name;
      synced.scene_offline_name = nameOf(synced.scene_offline_uuid) ?? synced.scene_offline_name;
    }
    const saving = onSave(synced).then((result) => {
      if (!result.ok) throw new Error(result.error);
      // The saved row is the new baseline: the save bar goes away, focus goes to the status.
      if (result.data) rowChanged(result.data);
      form.reset(result.data ? defaultsFrom(result.data) : synced);
      titleRef.current?.focus({ preventScroll: true });
      return result;
    });
    toast.promise(saving, {
      loading: "Saving switcher settings…",
      success: "Saved. The switcher picks this up within a second.",
      error: (err: Error) => err.message || "Could not save settings",
    });
    await saving.catch(() => undefined);
  }

  function setPreset(next: PresetValue) {
    const opts = { shouldDirty: true, shouldValidate: form.formState.isSubmitted };
    form.setValue("preset", next.preset, opts);
    form.setValue("custom_settings", next.custom_settings, opts);
  }

  const sceneSelectDisabled = !obsConnected && scenes.length === 0;

  return (
    <Form {...form}>
      <form
        ref={formRef}
        onSubmit={form.handleSubmit(onSubmit, () => setFocusRequest((n) => n + 1))}
        className="space-y-4"
      >
        {/* Locked while a save runs, so no edit is lost when the saved values come back. */}
        <fieldset disabled={isSubmitting} className="m-0 min-w-0 space-y-4 border-0 p-0">
          <StatusBlock
            form={form}
            scenes={scenes}
            savedRow={savedRow}
            titleRef={titleRef}
            onRowChange={rowChanged}
            live={
              status === undefined
                ? undefined
                : { status, socketConnected: statusConnected ?? false, currentScene: currentScene ?? null }
            }
            obsConnected={obsConnected}
            onSwitchScene={onSwitchScene}
            onHold={onHold}
            onRelease={onRelease}
          />

          {enabled ? (
            <>
              <SettingCard
                title="Where are you streaming?"
                description="Sets how patient the switcher is."
                top={<PlaceCards value={presetValue} onChange={setPreset} />}
              >
                <FrozenTime value={presetValue} onChange={setPreset} />
                <Collapsible open={allOpen || !!errors.custom_settings} onOpenChange={setAllOpen}>
                  <CollapsibleTrigger className="group/all flex min-h-14 w-full items-center justify-between gap-3 px-4 py-3 text-left text-sm font-medium outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50">
                    All values
                    <ChevronDown
                      className="h-4 w-4 transition-transform group-data-[state=open]/all:rotate-180 motion-reduce:transition-none"
                      aria-hidden
                    />
                  </CollapsibleTrigger>
                  <CollapsibleContent className="border-t">
                    <AllSettingsRows
                      value={presetValue}
                      errors={
                        errors.custom_settings as
                          | Partial<Record<keyof AutoSwitcherSettings, { message?: string }>>
                          | undefined
                      }
                      onChange={setPreset}
                    />
                  </CollapsibleContent>
                </Collapsible>
              </SettingCard>

              <ScenesCard form={form} scenes={scenes} disabled={sceneSelectDisabled} />
              <MoreOptions form={form} scenes={scenes} sceneItems={sceneItems} cameras={cameras} />
            </>
          ) : null}
        </fieldset>

        {showBar ? (
          // Sticky in the flow, so it never hides the end of the page.
          <div
            ref={barRef}
            className="sticky z-10"
            style={{ bottom: `calc(${lift}px + env(safe-area-inset-bottom, 0px) + 0.75rem)` }}
          >
            <div className="flex flex-wrap items-center gap-2 rounded-xl border bg-card px-4 py-3">
              <p className="min-w-0 flex-1 text-sm" role="status">
                {hasErrors ? "Fix the marked settings." : "You have unsaved changes"}
              </p>
              <Button
                type="button"
                variant="outline"
                className="h-11 sm:h-9"
                onClick={() => {
                  form.reset();
                  titleRef.current?.focus({ preventScroll: true });
                }}
                disabled={isSubmitting}
              >
                Discard
              </Button>
              <Button type="submit" className="h-11 sm:h-9" disabled={isSubmitting}>
                Save changes
              </Button>
            </div>
          </div>
        ) : null}
      </form>
    </Form>
  );
}

/**
 * How far the save bar must sit above the bottom so a fixed banner there does
 * not cover it. The cookie banner publishes its room (--cookie-banner-space)
 * and its left edge (--cookie-banner-left); on a phone it spans the width, on
 * a desktop it is a corner card and lifts the bar only when the two overlap.
 */
function useBottomLift(barRef: RefObject<HTMLDivElement | null>, shown: boolean): number {
  const [lift, setLift] = useState(0);
  useEffect(() => {
    if (!shown) return;
    const update = () => {
      const bar = barRef.current;
      const css = getComputedStyle(document.documentElement);
      const space = parseFloat(css.getPropertyValue("--cookie-banner-space")) || 0;
      const left = parseFloat(css.getPropertyValue("--cookie-banner-left")) || 0;
      setLift(bar && space > 0 && bar.getBoundingClientRect().right > left ? space : 0);
    };
    update();
    window.addEventListener("resize", update);
    window.addEventListener("cookie-banner-change", update);
    return () => {
      window.removeEventListener("resize", update);
      window.removeEventListener("cookie-banner-change", update);
    };
  }, [barRef, shown]);
  return lift;
}
