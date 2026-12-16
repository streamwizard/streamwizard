"use client";

import { useEffect, useState, type ComponentType } from "react";
import { useWatch, type UseFormReturn } from "react-hook-form";
import { toast } from "sonner";
import type { AutoSwitcherStatus } from "@repo/schemas/auto-switcher/auto-switcher";
import type { AutoSwitcherFormValues } from "@repo/schemas/auto-switcher/form";
import type { AutoSwitcherSceneRef } from "@repo/schemas/auto-switcher/settings";
import { Button, FormControl, FormField, FormItem, FormLabel, Progress, Switch, cn } from "@repo/ui";
import { Activity, CircleStop, Power, PowerOff, TriangleAlert } from "lucide-react";
import { HoldControls, type HoldActions } from "./auto-switcher-override-controls";
import {
  STATUS_ICONS,
  formatRemaining,
  progressText,
  reasonLabel,
  sceneStrip,
  statusText,
} from "./auto-switcher-status-text";
import type { Scene } from "./use-obs-websocket";

/** What the page knows live. Leave it out where there is no live status (web-admin). */
export interface LiveSwitcherState {
  status: AutoSwitcherStatus | null;
  /** OBS's program scene name, used when the status names no scene. */
  currentScene: string | null;
}

// The top of the switcher page: what it does now, the on/off switch (a form
// field, saved with the rest), the scenes with the one on air, and the actions.
export function StatusBlock({
  form,
  scenes,
  live,
  obsConnected,
  onSwitchScene,
  ...hold
}: HoldActions & {
  form: UseFormReturn<AutoSwitcherFormValues>;
  scenes: Scene[];
  live?: LiveSwitcherState;
  obsConnected: boolean;
  onSwitchScene?: (sceneName: string) => Promise<void>;
}) {
  const v = useWatch({ control: form.control });
  const status = live?.status ?? null;
  const [now, setNow] = useState(() => Date.now());
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!status) return;
    const id = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(id);
  }, [status]);

  const line = status ? statusText(status, now) : null;
  const [Icon, title, detail]: [ComponentType<{ className?: string }>, string, string | null] = !v.enabled
    ? [PowerOff, "Auto switcher is off", "Turn it on to switch scenes in OBS when your connection drops."]
    : !live
      ? [Power, "Auto switcher is on", "Live status shows on the streamer's dashboard."]
      : !line
        ? [Activity, "No live status yet", "Start streaming and this fills in."]
        : [STATUS_ICONS[line.kind], line.title, line.detail];

  const nameOf = (r: { uuid?: string | null; name?: string | null } | null | undefined): AutoSwitcherSceneRef | null =>
    r?.uuid ? { uuid: r.uuid, name: scenes.find((s) => s.sceneUuid === r.uuid)?.sceneName ?? r.name ?? null } : null;
  const actual = status?.actual_scene;
  const onAir = !live
    ? null
    : actual
      ? { uuid: actual.uuid, name: actual.name ?? "Unnamed scene" }
      : live.currentScene
        ? { uuid: null, name: live.currentScene }
        : null;
  const strip = sceneStrip(
    {
      live: (v.live_scenes ?? []).map(nameOf).filter((r): r is AutoSwitcherSceneRef => r !== null),
      low: nameOf({ uuid: v.scene_degraded_uuid, name: v.scene_degraded_name }),
      offline: nameOf({ uuid: v.scene_offline_uuid, name: v.scene_offline_name }),
    },
    onAir,
  );

  // "Go back" only after an unmanaged scene: after a manual change between its own
  // scenes the switcher would see going back as manual too. The target is the saved first live scene.
  const savedFirst = scenes.find((s) => s.sceneUuid === form.formState.defaultValues?.live_scenes?.[0]?.uuid);
  const goBack =
    status?.pause_reason === "unmanaged_scene" && line?.kind === "paused" && obsConnected && onSwitchScene && savedFirst
      ? savedFirst
      : null;
  async function goBackNow(sceneName: string) {
    setBusy(true);
    try {
      await onSwitchScene?.(sceneName);
    } catch {
      toast.error("Could not switch the scene. Check that OBS is running and try again.");
    } finally {
      setBusy(false);
    }
  }
  const progress = progressText(status?.progress);

  return (
    <section className="space-y-4 rounded-xl border bg-card p-4">
      <h2 className="sr-only">Auto switcher</h2>
      <div className="flex items-center gap-3">
        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-muted">
          <Icon className="h-5 w-5" aria-hidden />
        </div>
        <div className="min-w-0 flex-1">
          <p className="text-base font-medium" aria-live="polite">
            {title}
          </p>
          {detail ? <p className="text-sm text-muted-foreground tabular-nums">{detail}</p> : null}
        </div>
        <FormField
          control={form.control}
          name="enabled"
          render={({ field }) => (
            <FormItem className="flex items-center gap-0">
              <FormLabel className="flex min-h-11 cursor-pointer items-center px-2 text-sm">
                {field.value ? "On" : "Off"}
              </FormLabel>
              <FormControl>
                <Switch checked={field.value} onCheckedChange={field.onChange} aria-label="Auto switcher on" />
              </FormControl>
            </FormItem>
          )}
        />
      </div>

      {v.enabled ? (
        <>
          {strip.length > 0 ? (
            <ul className="flex flex-wrap gap-2" aria-label="Scenes">
              {strip.map((t) => (
                <li
                  key={t.key}
                  className={cn(
                    "min-w-32 flex-1 rounded-lg border px-3 py-2",
                    t.onAir && "border-foreground ring-1 ring-foreground",
                  )}
                >
                  <p className="text-xs text-muted-foreground">{t.situation}</p>
                  <p className="truncate text-sm font-medium">
                    {t.name}
                    {t.onAir ? <span className="text-xs font-normal text-muted-foreground"> on air</span> : null}
                  </p>
                </li>
              ))}
            </ul>
          ) : null}

          {progress ? (
            <div className="space-y-1">
              <p className="text-sm text-muted-foreground tabular-nums">{progress.text}</p>
              <Progress value={progress.percent} aria-label={progress.text} />
            </div>
          ) : null}

          <HoldControls
            {...hold}
            scenes={scenes}
            held={live ? status?.override != null : null}
            before={
              goBack ? (
                <Button
                  type="button"
                  className="h-11 sm:h-9"
                  disabled={busy}
                  onClick={() => goBackNow(goBack.sceneName)}
                >
                  Go back to {goBack.sceneName}
                </Button>
              ) : null
            }
          />

          {status ? <QuietLines status={status} now={now} /> : null}
        </>
      ) : null}
    </section>
  );
}

function QuietLines({ status, now }: { status: AutoSwitcherStatus; now: number }) {
  const last = status.last_switch;
  return (
    <div className="space-y-1 text-sm text-muted-foreground tabular-nums">
      {status.selected_session?.label ? <p>Watching {status.selected_session.label}</p> : null}
      {status.auto_stop_deadline ? (
        <p className="flex items-center gap-2 text-foreground">
          <CircleStop className="h-4 w-4 shrink-0" aria-hidden />
          The stream stops in {formatRemaining(status.auto_stop_deadline - now)} unless the connection comes back.
        </p>
      ) : null}
      {status.last_error ? (
        <p className="flex items-start gap-2 text-destructive">
          <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
          Problem: {status.last_error}
        </p>
      ) : null}
      {last ? (
        <p>
          Last switch at {new Date(last.at).toLocaleTimeString()}: {last.from_scene ? `${last.from_scene} to ` : ""}
          <span className="font-medium text-foreground">{last.to_scene}</span> ({reasonLabel(last.reason)}
          {last.detail ? `: ${last.detail}` : ""}).
        </p>
      ) : (
        <p>No switches yet this session.</p>
      )}
    </div>
  );
}
