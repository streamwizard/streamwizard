"use client";

import { useState } from "react";
import { useWatch, type UseFormReturn } from "react-hook-form";
import type { AutoSwitcherFormValues } from "@repo/schemas/auto-switcher/form";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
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
  Switch,
  Textarea,
} from "@repo/ui";
import { ChevronDown, SlidersHorizontal } from "lucide-react";
import { type Camera, cameraOptions, optionsSummary } from "./auto-switcher-view";
import { SWITCH_ON } from "./setting-row";
import type { Scene, SceneItem } from "./use-obs-websocket";

type Form = UseFormReturn<AutoSwitcherFormValues>;

const OPTION_FIELDS = [
  "chat_template_degraded",
  "chat_template_offline",
  "chat_template_recovered",
  "warning_source_uuid",
  "auto_stop_minutes",
  "pinned_stream_key_id",
] as const;

const ROW = "px-4 py-3";

/** A select can't have an empty value. */
const NO_PIN = "latest";

// "More options": event log, chat messages, warning source, auto stop and the
// camera pin, folded under one row that says what is on. Opens by itself when
// one of its fields has an error.
export function MoreOptions({
  form,
  scenes,
  sceneItems,
  cameras,
}: {
  form: Form;
  scenes: Scene[];
  sceneItems: Record<string, SceneItem[]>;
  cameras: readonly Camera[];
}) {
  const [open, setOpen] = useState(false);
  const v = useWatch({ control: form.control }) as AutoSwitcherFormValues;
  const hasError = OPTION_FIELDS.some((f) => form.formState.errors[f]);
  const firstLive = scenes.find((s) => s.sceneUuid === v.live_scenes?.[0]?.uuid);
  const pinnable = cameraOptions(cameras, { id: v.pinned_stream_key_id, label: v.pinned_stream_key_label });
  const sources = firstLive ? (sceneItems[firstLive.sceneName] ?? []) : [];

  return (
    <Collapsible open={open || hasError} onOpenChange={setOpen} className="overflow-hidden rounded-xl border bg-card">
      <CollapsibleTrigger className="group/more flex min-h-14 w-full items-center gap-3 px-4 py-3 text-left outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50">
        <SlidersHorizontal className="h-5 w-5 shrink-0" aria-hidden />
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-medium">More options</span>
          <span className="block text-sm text-muted-foreground">{optionsSummary(v)}</span>
        </span>
        <ChevronDown
          className="h-4 w-4 shrink-0 transition-transform group-data-[state=open]/more:rotate-180 motion-reduce:transition-none"
          aria-hidden
        />
      </CollapsibleTrigger>
      <CollapsibleContent className="divide-y divide-border border-t">
        <Toggle
          form={form}
          name="log_events_enabled"
          title="Log switches to your stream events"
          description="Every switch shows up in your activity feed and VOD timeline, with the reason it happened."
        />
        <Toggle
          form={form}
          name="chat_notices_enabled"
          title="Post in Twitch chat when it switches"
          description="Goes out as you, not as a bot. {bitrate}, {rtt}, {loss} and {scene} get filled in with the numbers behind the switch."
        />
        {v.chat_notices_enabled ? (
          <div className={`grid gap-3 sm:grid-cols-3 ${ROW}`}>
            <ChatTemplate form={form} name="chat_template_degraded" label="Bad connection" />
            <ChatTemplate form={form} name="chat_template_offline" label="Connection lost" />
            <ChatTemplate form={form} name="chat_template_recovered" label="Back live" />
          </div>
        ) : null}
        <Toggle
          form={form}
          name="warning_source_enabled"
          title="Show a warning source before switching"
          description="Shows a source in your live scene, like a bad-connection banner, after 2 seconds of bad connection. It hides again when the connection is good."
        />
        {v.warning_source_enabled ? (
          <FormField
            control={form.control}
            name="warning_source_uuid"
            render={({ field }) => (
              <FormItem className={ROW}>
                <FormLabel>Warning source (in your first live scene)</FormLabel>
                <Select
                  value={field.value ?? ""}
                  onValueChange={(uuid) => {
                    field.onChange(uuid);
                    form.setValue(
                      "warning_source_name",
                      sources.find((i) => i.sourceUuid === uuid)?.sourceName ?? null,
                    );
                  }}
                  disabled={sources.length === 0}
                >
                  <FormControl>
                    <SelectTrigger className="h-11 w-full sm:h-9 sm:w-72">
                      <SelectValue placeholder={sources.length ? "Pick a source" : "Pick your live scene first"} />
                    </SelectTrigger>
                  </FormControl>
                  <SelectContent>
                    {sources.map((item) => (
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
        ) : null}
        <Toggle
          form={form}
          name="auto_stop_enabled"
          title="Stop the stream after a long outage"
          description="Stops the stream in OBS when the connection has been lost this long. No BRB loop for three hours."
        />
        {v.auto_stop_enabled ? (
          <FormField
            control={form.control}
            name="auto_stop_minutes"
            render={({ field }) => (
              <FormItem className={ROW}>
                <FormLabel>Minutes without connection</FormLabel>
                <FormControl>
                  <Input
                    type="number"
                    min={1}
                    max={120}
                    className="h-11 max-w-40 sm:h-9"
                    value={field.value}
                    onChange={(e) => field.onChange(Number(e.target.value))}
                  />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
        ) : null}
        <FormField
          control={form.control}
          name="pinned_stream_key_id"
          render={({ field }) => (
            <FormItem className={ROW}>
              <FormLabel>Only watch one camera</FormLabel>
              <Select
                value={field.value ?? NO_PIN}
                onValueChange={(id) => {
                  const camera = pinnable.find((one) => one.id === id);
                  field.onChange(camera?.id ?? null);
                  form.setValue("pinned_stream_key_label", camera?.label ?? null);
                }}
              >
                <FormControl>
                  <SelectTrigger className="h-11 w-full sm:h-9 sm:w-72">
                    <SelectValue />
                  </SelectTrigger>
                </FormControl>
                <SelectContent>
                  <SelectItem value={NO_PIN}>Your most recent stream</SelectItem>
                  {pinnable.map(({ id, label }) => (
                    <SelectItem key={id} value={id}>
                      {label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <FormDescription>These are your stream keys. The switcher only looks at the one you pick.</FormDescription>
              <FormMessage />
            </FormItem>
          )}
        />
      </CollapsibleContent>
    </Collapsible>
  );
}

type ToggleName = "log_events_enabled" | "chat_notices_enabled" | "warning_source_enabled" | "auto_stop_enabled";

function Toggle({
  form,
  name,
  title,
  description,
}: {
  form: Form;
  name: ToggleName;
  title: string;
  description: string;
}) {
  return (
    <FormField
      control={form.control}
      name={name}
      render={({ field }) => (
        <FormItem className={`flex items-center justify-between gap-4 ${ROW}`}>
          <div className="space-y-0.5">
            <FormLabel>{title}</FormLabel>
            <FormDescription>{description}</FormDescription>
          </div>
          <FormControl>
            <Switch className={SWITCH_ON} checked={field.value} onCheckedChange={field.onChange} />
          </FormControl>
        </FormItem>
      )}
    />
  );
}

type TemplateName = "chat_template_degraded" | "chat_template_offline" | "chat_template_recovered";

function ChatTemplate({ form, name, label }: { form: Form; name: TemplateName; label: string }) {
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
