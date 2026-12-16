"use client";

import { useId, type ComponentType, type ReactNode } from "react";
import { useWatch, type UseFormReturn } from "react-hook-form";
import type { AutoSwitcherFormValues } from "@repo/schemas/auto-switcher/form";
import type { AutoSwitcherSceneRef } from "@repo/schemas/auto-switcher/settings";
import {
  Button,
  FormControl,
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@repo/ui";
import { ArrowUp, TriangleAlert, Wifi, WifiLow, WifiOff, X } from "lucide-react";
import { SettingCard } from "./setting-row";
import type { Scene } from "./use-obs-websocket";

// "What OBS shows": a scene for each situation. Good connection takes a list
// of live scenes, bad connection is optional, no connection is required.
// Everything shows and saves with OBS off; picking a new scene needs OBS's
// scene list.

type Form = UseFormReturn<AutoSwitcherFormValues>;

const MAX_LIVE_SCENES = 20;
const NONE = "__none__";

const NOT_IN_OBS = <span className="text-xs text-muted-foreground"> (not in OBS)</span>;

// A row: icon and text, the control at the right; on a phone the control goes below.
const ROW = "flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-start";
const CONTROL = "space-y-2 sm:w-72 sm:shrink-0";

function RowText({
  icon: Icon,
  label,
  description,
}: {
  icon: ComponentType<{ className?: string }>;
  label: ReactNode;
  description?: ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-1 items-start gap-3">
      <Icon className="mt-0.5 h-5 w-5 shrink-0" aria-hidden />
      <div className="min-w-0 space-y-0.5">
        {label}
        {description}
      </div>
    </div>
  );
}

export function ScenesCard({ form, scenes, disabled }: { form: Form; scenes: Scene[]; disabled: boolean }) {
  return (
    <SettingCard
      title="What OBS shows"
      description="Pick a scene for each situation."
      top={
        disabled ? (
          <p className="flex items-start gap-2 text-sm text-muted-foreground">
            <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
            OBS is not connected. Start your cloud OBS to pick new scenes. Saved scenes stay as they are.
          </p>
        ) : null
      }
    >
      <LiveScenesField form={form} scenes={scenes} disabled={disabled} />
      <SceneSelect
        form={form}
        name="scene_degraded_uuid"
        icon={WifiLow}
        label="Bad connection"
        hint="Optional."
        scenes={scenes}
        disabled={disabled}
        optional
      />
      <SceneSelect
        form={form}
        name="scene_offline_uuid"
        icon={WifiOff}
        label="No connection"
        scenes={scenes}
        disabled={disabled}
      />
    </SettingCard>
  );
}

function LiveScenesField({ form, scenes, disabled }: { form: Form; scenes: Scene[]; disabled: boolean }) {
  // useWatch: this component gets the form as a prop, so watch() would not re-render it.
  const list = (useWatch({ control: form.control, name: "live_scenes" }) ?? []) as AutoSwitcherSceneRef[];
  const errors = form.formState.errors.live_scenes;
  const error = errors?.message;
  // Item errors: a duplicate, or a name or id over the server's limit.
  const itemError = (i: number) => {
    const e = errors?.[i];
    return e?.message ?? e?.uuid?.message ?? e?.name?.message;
  };
  const headingId = useId();
  const errorId = useId();
  const set = (next: AutoSwitcherSceneRef[]) =>
    form.setValue("live_scenes", next, { shouldDirty: true, shouldValidate: form.formState.isSubmitted });
  const free = scenes.filter((s) => !list.some((l) => l.uuid === s.sceneUuid));

  const firstName = list[0] ? (scenes.find((s) => s.sceneUuid === list[0]!.uuid)?.sceneName ?? list[0].name) : null;

  return (
    <div className={ROW}>
      <RowText
        icon={Wifi}
        label={
          <p id={headingId} className="text-sm font-medium">
            Good connection
          </p>
        }
        description={
          <p className="text-sm text-muted-foreground">
            {firstName ? `${firstName} is used when you come back.` : "The first one is used when you come back."}
          </p>
        }
      />
      <div className={CONTROL}>
        {list.length > 0 ? (
          <ul className="space-y-1" aria-labelledby={headingId} aria-describedby={error ? errorId : undefined}>
            {list.map((ref, index) => {
              const inObs = scenes.find((s) => s.sceneUuid === ref.uuid);
              const name = inObs?.sceneName ?? ref.name ?? "Unnamed scene";
              const message = itemError(index);
              return (
                <li
                  key={`${index}-${ref.uuid}`}
                  className="rounded-md border px-3 py-1.5 text-sm"
                  // Focus target for the save bar when this item has an error.
                  tabIndex={message ? -1 : undefined}
                  data-invalid={message ? "true" : undefined}
                >
                  <div className="flex items-center gap-2">
                    <span className="min-w-0 flex-1 truncate">
                      {name}
                      {!inObs && scenes.length > 0 ? NOT_IN_OBS : null}
                    </span>
                    {index === 0 ? (
                      <span className="text-xs text-muted-foreground">First</span>
                    ) : (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="h-11 sm:h-8"
                        onClick={() => set([ref, ...list.filter((_, i) => i !== index)])}
                      >
                        <ArrowUp className="h-3.5 w-3.5" aria-hidden />
                        Make first
                      </Button>
                    )}
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="h-11 w-11 sm:h-8 sm:w-8"
                      aria-label={`Remove ${name}`}
                      onClick={() => set(list.filter((_, i) => i !== index))}
                    >
                      <X className="h-4 w-4" aria-hidden />
                    </Button>
                  </div>
                  {message ? <p className="text-xs text-destructive">{message}</p> : null}
                </li>
              );
            })}
          </ul>
        ) : null}
        {list.length < MAX_LIVE_SCENES ? (
          <Select
            value=""
            disabled={disabled || free.length === 0}
            onValueChange={(uuid) => {
              const scene = scenes.find((s) => s.sceneUuid === uuid);
              if (scene) set([...list, { uuid, name: scene.sceneName }]);
            }}
          >
            <SelectTrigger
              className="h-11 w-full sm:h-9"
              aria-label="Add a live scene"
              aria-describedby={error ? errorId : undefined}
              aria-invalid={error ? true : undefined}
            >
              <SelectValue placeholder={disabled ? "OBS not connected" : "Add a live scene"} />
            </SelectTrigger>
            <SelectContent>
              {free.map((scene) => (
                <SelectItem key={scene.sceneUuid} value={scene.sceneUuid}>
                  {scene.sceneName}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : (
          <p className="text-xs text-muted-foreground">20 live scenes is the most it takes.</p>
        )}
        {error ? (
          <p id={errorId} className="text-xs text-destructive">
            {error}
          </p>
        ) : null}
      </div>
    </div>
  );
}

function SceneSelect({
  form,
  name,
  icon,
  label,
  hint,
  scenes,
  disabled,
  optional,
}: {
  form: Form;
  name: "scene_degraded_uuid" | "scene_offline_uuid";
  icon: ComponentType<{ className?: string }>;
  label: string;
  hint?: string;
  scenes: Scene[];
  disabled: boolean;
  /** Adds an empty choice: "Same as no connection". */
  optional?: boolean;
}) {
  const nameField = name === "scene_degraded_uuid" ? "scene_degraded_name" : "scene_offline_name";
  return (
    <FormField
      control={form.control}
      name={name}
      render={({ field }) => {
        const inObs = scenes.find((s) => s.sceneUuid === field.value);
        const storedName = form.getValues(nameField);
        const missing = field.value && !inObs && scenes.length > 0;
        return (
          <FormItem className={ROW}>
            <RowText
              icon={icon}
              label={<FormLabel>{label}</FormLabel>}
              description={hint ? <FormDescription>{hint}</FormDescription> : undefined}
            />
            <div className={CONTROL}>
              <Select
                value={field.value ?? (optional ? NONE : "")}
                disabled={disabled}
                onValueChange={(uuid) => {
                  const picked = uuid === NONE ? null : uuid;
                  field.onChange(picked);
                  form.setValue(nameField, scenes.find((s) => s.sceneUuid === picked)?.sceneName ?? null, {
                    shouldDirty: true,
                  });
                }}
              >
                <FormControl>
                  <SelectTrigger className="h-11 w-full sm:h-9">
                    <SelectValue placeholder={disabled ? "OBS not connected" : "Pick a scene"}>
                      {field.value ? (
                        <>
                          {inObs?.sceneName ?? storedName ?? "Unnamed scene"}
                          {missing ? NOT_IN_OBS : null}
                        </>
                      ) : optional ? (
                        "Same as no connection"
                      ) : undefined}
                    </SelectValue>
                  </SelectTrigger>
                </FormControl>
                <SelectContent>
                  {optional ? <SelectItem value={NONE}>Same as no connection</SelectItem> : null}
                  {scenes.map((scene) => (
                    <SelectItem key={scene.sceneUuid} value={scene.sceneUuid}>
                      {scene.sceneName}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <FormMessage />
            </div>
          </FormItem>
        );
      }}
    />
  );
}
