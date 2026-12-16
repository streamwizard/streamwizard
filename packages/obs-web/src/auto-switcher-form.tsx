"use client";

import { useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { toast } from "sonner";
import {
  autoSwitcherFormSchema,
  defaultsFrom,
  type AutoSwitcherConfigRowLike,
  type AutoSwitcherFormValues,
} from "@repo/schemas/auto-switcher/form";
import type { AutoSwitcherSettings } from "@repo/schemas/auto-switcher/settings";
import {
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  Form,
  FormControl,
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Separator,
  Switch,
  Textarea,
} from "@repo/ui";
import { AlertTriangle, ChevronDown } from "lucide-react";
import { AllSettingsRows, PlaceSettings, type PresetValue } from "./auto-switcher-place";
import { LiveScenesField, SceneSelect } from "./auto-switcher-scenes";
import { SettingSection } from "./setting-row";
import type { Scene, SceneItem } from "./use-obs-websocket";

export interface AutoSwitcherFormProps {
  initialConfig: AutoSwitcherConfigRowLike | null;
  scenes: Scene[];
  sceneItems: Record<string, SceneItem[]>;
  obsConnected: boolean;
  /**
   * Server action that persists the form. The dashboard saves for the
   * signed-in streamer, web-admin saves for the instance's owner. Same form,
   * different scope.
   */
  onSave: (values: AutoSwitcherFormValues) => Promise<{ ok: boolean; error?: string }>;
}

export function AutoSwitcherForm({ initialConfig, scenes, sceneItems, obsConnected, onSave }: AutoSwitcherFormProps) {
  const form = useForm<AutoSwitcherFormValues>({
    resolver: zodResolver(autoSwitcherFormSchema),
    defaultValues: defaultsFrom(initialConfig),
  });

  const [allOpen, setAllOpen] = useState(false);
  const enabled = form.watch("enabled");
  const presetValue: PresetValue = { preset: form.watch("preset"), custom_settings: form.watch("custom_settings") };
  const chatNotices = form.watch("chat_notices_enabled");
  const warningSource = form.watch("warning_source_enabled");
  const autoStop = form.watch("auto_stop_enabled");
  const liveSceneUuid = form.watch("live_scenes")[0]?.uuid;

  const liveScene = scenes.find((s) => s.sceneUuid === liveSceneUuid);
  const liveSceneSources = liveScene ? (sceneItems[liveScene.sceneName] ?? []) : [];

  function onSubmit(values: AutoSwitcherFormValues) {
    // Names are display-only (uuids drive OBS). Refresh them from the live
    // scene list so a renamed scene shows its current name everywhere.
    const synced = { ...values };
    if (scenes.length > 0) {
      const nameOf = (uuid: string | null) => scenes.find((s) => s.sceneUuid === uuid)?.sceneName ?? null;
      synced.live_scenes = synced.live_scenes.map((s) => ({ ...s, name: nameOf(s.uuid) ?? s.name }));
      synced.scene_degraded_name = nameOf(synced.scene_degraded_uuid) ?? synced.scene_degraded_name;
      synced.scene_offline_name = nameOf(synced.scene_offline_uuid) ?? synced.scene_offline_name;
    }
    toast.promise(
      onSave(synced).then((result) => {
        if (!result.ok) throw new Error(result.error);
        return result;
      }),
      {
        loading: "Saving switcher settings…",
        success: "Saved. The switcher picks this up within a second.",
        error: (err: Error) => err.message || "Could not save settings",
      },
    );
  }

  function setPreset(next: PresetValue) {
    const opts = { shouldDirty: true, shouldValidate: form.formState.isSubmitted };
    form.setValue("preset", next.preset, opts);
    form.setValue("custom_settings", next.custom_settings, opts);
  }

  const sceneSelectDisabled = !obsConnected && scenes.length === 0;

  return (
    <Form {...form}>
      <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-4">
        <Card>
          <CardHeader>
            <div className="flex items-center justify-between">
              <div>
                <CardTitle className="text-base">Auto switcher</CardTitle>
                <CardDescription>
                  Watches your stream and switches scenes in OBS when your connection drops. It switches back when the connection is good again.
                </CardDescription>
              </div>
              <FormField
                control={form.control}
                name="enabled"
                render={({ field }) => (
                  <FormItem>
                    <FormControl>
                      <Switch checked={field.value} onCheckedChange={field.onChange} aria-label="Auto switcher on" />
                    </FormControl>
                  </FormItem>
                )}
              />
            </div>
          </CardHeader>

          {enabled ? (
            <CardContent className="space-y-6">
              {sceneSelectDisabled ? (
                <p className="flex items-center gap-2 text-sm text-muted-foreground">
                  <AlertTriangle className="h-4 w-4" />
                  OBS is not connected. Start your cloud OBS to pick new scenes. Saved scenes stay as they are.
                </p>
              ) : null}

              <SettingSection title="Where are you streaming?">
                <PlaceSettings value={presetValue} onChange={setPreset} />
                <Collapsible open={allOpen || !!form.formState.errors.custom_settings} onOpenChange={setAllOpen}>
                  <CollapsibleTrigger className="group/all flex min-h-14 w-full items-center justify-between gap-3 px-4 py-3 text-left text-sm font-medium">
                    All values
                    <ChevronDown className="h-4 w-4 transition-transform group-data-[state=open]/all:rotate-180" aria-hidden />
                  </CollapsibleTrigger>
                  <CollapsibleContent className="divide-y divide-border border-t">
                    <AllSettingsRows
                      value={presetValue}
                      errors={form.formState.errors.custom_settings as Partial<Record<keyof AutoSwitcherSettings, { message?: string }>> | undefined}
                      onChange={setPreset}
                    />
                  </CollapsibleContent>
                </Collapsible>
              </SettingSection>

              <SettingSection title="Your scenes">
                <LiveScenesField form={form} scenes={scenes} disabled={sceneSelectDisabled} />
                <SceneSelect
                  form={form}
                  name="scene_degraded_uuid"
                  label="Bad-connection scene (optional)"
                  hint="Empty means the scene below."
                  scenes={scenes}
                  disabled={sceneSelectDisabled}
                  optional
                />
                <SceneSelect
                  form={form}
                  name="scene_offline_uuid"
                  label="Connection-lost scene"
                  hint="Shown when the picture is gone."
                  scenes={scenes}
                  disabled={sceneSelectDisabled}
                />
              </SettingSection>

              <Separator />

              {/* Features */}
              <div className="space-y-4">
                <FeatureToggle
                  form={form}
                  name="log_events_enabled"
                  title="Log switches to your stream events"
                  description="Every switch shows up in your activity feed and VOD timeline, with the reason it happened."
                />

                <FeatureToggle
                  form={form}
                  name="chat_notices_enabled"
                  title="Post in Twitch chat when it switches"
                  description="Goes out as you, not as a bot. {bitrate}, {rtt}, {loss} and {scene} get filled in with the numbers behind the switch."
                />
                {chatNotices ? (
                  <div className="grid gap-3 pl-4 sm:grid-cols-3">
                    <ChatTemplateField form={form} name="chat_template_degraded" label="Bad connection" />
                    <ChatTemplateField form={form} name="chat_template_offline" label="Connection lost" />
                    <ChatTemplateField form={form} name="chat_template_recovered" label="Back live" />
                  </div>
                ) : null}

                <FeatureToggle
                  form={form}
                  name="warning_source_enabled"
                  title="Show a warning source before switching"
                  description="Shows a source in your live scene, like a bad-connection banner, after 2 seconds of bad connection. It hides again when the connection is good."
                />
                {warningSource ? (
                  <div className="pl-4">
                    <FormField
                      control={form.control}
                      name="warning_source_uuid"
                      render={({ field }) => (
                        <FormItem className="max-w-xs">
                          <FormLabel>Warning source (in your first live scene)</FormLabel>
                          <Select
                            value={field.value ?? ""}
                            onValueChange={(uuid) => {
                              field.onChange(uuid);
                              form.setValue("warning_source_name", liveSceneSources.find((i) => i.sourceUuid === uuid)?.sourceName ?? null);
                            }}
                            disabled={liveSceneSources.length === 0}
                          >
                            <FormControl>
                              <SelectTrigger>
                                <SelectValue placeholder={liveSceneSources.length ? "Pick a source" : "Pick your live scene first"} />
                              </SelectTrigger>
                            </FormControl>
                            <SelectContent>
                              {liveSceneSources.map((item) => (
                                <SelectItem key={item.sourceUuid} value={item.sourceUuid}>
                                  {item.sourceName}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                  </div>
                ) : null}

                <FeatureToggle
                  form={form}
                  name="auto_stop_enabled"
                  title="Stop the stream after a long outage"
                  description="Stops the stream in OBS when the connection has been lost this long. No BRB loop for three hours."
                />
                {autoStop ? (
                  <div className="pl-4">
                    <FormField
                      control={form.control}
                      name="auto_stop_minutes"
                      render={({ field }) => (
                        <FormItem className="max-w-40">
                          <FormLabel>Minutes without connection</FormLabel>
                          <FormControl>
                            <Input type="number" min={1} max={120} value={field.value} onChange={(e) => field.onChange(Number(e.target.value))} />
                          </FormControl>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                  </div>
                ) : null}

                <FormField
                  control={form.control}
                  name="pinned_stream_key_label"
                  render={({ field }) => (
                    <FormItem className="max-w-xs">
                      <FormLabel>Only watch one camera (optional)</FormLabel>
                      <FormControl>
                        <Input
                          placeholder="Stream key label, e.g. Camera 1"
                          value={field.value ?? ""}
                          onChange={(e) => field.onChange(e.target.value || null)}
                        />
                      </FormControl>
                      <FormDescription>Leave empty to always watch your most recent stream.</FormDescription>
                    </FormItem>
                  )}
                />
              </div>
            </CardContent>
          ) : null}
        </Card>

        <Button type="submit" disabled={form.formState.isSubmitting}>
          Save switcher settings
        </Button>
      </form>
    </Form>
  );
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function FeatureToggle({ form, name, title, description }: { form: any; name: keyof AutoSwitcherFormValues; title: string; description: string }) {
  return (
    <FormField
      control={form.control}
      name={name}
      render={({ field }) => (
        <FormItem className="flex items-center justify-between gap-4">
          <div>
            <FormLabel>{title}</FormLabel>
            <FormDescription>{description}</FormDescription>
          </div>
          <FormControl>
            <Switch checked={!!field.value} onCheckedChange={field.onChange} />
          </FormControl>
        </FormItem>
      )}
    />
  );
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function ChatTemplateField({ form, name, label }: { form: any; name: keyof AutoSwitcherFormValues; label: string }) {
  return (
    <FormField
      control={form.control}
      name={name}
      render={({ field }) => (
        <FormItem>
          <FormLabel className="text-xs">{label}</FormLabel>
          <FormControl>
            <Textarea rows={2} value={field.value ?? ""} onChange={field.onChange} maxLength={400} />
          </FormControl>
          <FormMessage />
        </FormItem>
      )}
    />
  );
}
