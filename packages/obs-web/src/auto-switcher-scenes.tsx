"use client";

import { useId } from "react";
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
import { ArrowUp, X } from "lucide-react";
import type { Scene } from "./use-obs-websocket";

// "Your scenes": live scenes, the optional bad-connection scene and the
// connection-lost scene. Everything shows and saves with OBS off; picking a
// new scene needs OBS's scene list.

type Form = UseFormReturn<AutoSwitcherFormValues>;

const MAX_LIVE_SCENES = 20;
const NONE = "__none__";

const NOT_IN_OBS = <span className="text-xs text-muted-foreground"> (not in OBS)</span>;

export function LiveScenesField({ form, scenes, disabled }: { form: Form; scenes: Scene[]; disabled: boolean }) {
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

  return (
    <div className="space-y-2 px-4 py-3">
      <div>
        <p id={headingId} className="text-sm font-medium">
          Live scenes
        </p>
        <p className="text-xs text-muted-foreground">The first one is used when you come back.</p>
      </div>
      {list.length > 0 ? (
        <ul className="space-y-1" aria-labelledby={headingId} aria-describedby={error ? errorId : undefined}>
          {list.map((ref, index) => {
            const inObs = scenes.find((s) => s.sceneUuid === ref.uuid);
            const name = inObs?.sceneName ?? ref.name ?? "Unnamed scene";
            const message = itemError(index);
            return (
              <li key={`${index}-${ref.uuid}`} className="rounded-md border px-3 py-1.5 text-sm">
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
                    className="h-8 w-8"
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
            className="w-full sm:w-64"
            aria-label="Add a live scene"
            aria-describedby={error ? errorId : undefined}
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
  );
}

export function SceneSelect({
  form,
  name,
  label,
  hint,
  scenes,
  disabled,
  optional,
}: {
  form: Form;
  name: "scene_degraded_uuid" | "scene_offline_uuid";
  label: string;
  hint: string;
  scenes: Scene[];
  disabled: boolean;
  /** Adds a "None" choice. */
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
          <FormItem className="px-4 py-3">
            <FormLabel>{label}</FormLabel>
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
                <SelectTrigger className="w-full sm:w-64">
                  <SelectValue placeholder={disabled ? "OBS not connected" : "Pick a scene"}>
                    {field.value ? (
                      <>
                        {inObs?.sceneName ?? storedName ?? "Unnamed scene"}
                        {missing ? NOT_IN_OBS : null}
                      </>
                    ) : optional ? (
                      "None"
                    ) : undefined}
                  </SelectValue>
                </SelectTrigger>
              </FormControl>
              <SelectContent>
                {optional ? <SelectItem value={NONE}>None</SelectItem> : null}
                {scenes.map((scene) => (
                  <SelectItem key={scene.sceneUuid} value={scene.sceneUuid}>
                    {scene.sceneName}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <FormDescription>{hint}</FormDescription>
            <FormMessage />
          </FormItem>
        );
      }}
    />
  );
}
