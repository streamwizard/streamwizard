"use client";

import { useEffect, useState, type ComponentType, type RefObject } from "react";
import { useWatch, type UseFormReturn } from "react-hook-form";
import { toast } from "sonner";
import type { AutoSwitcherStatus } from "@repo/schemas/auto-switcher/auto-switcher";
import {
  defaultsFrom,
  type AutoSwitcherConfigRowLike,
  type AutoSwitcherFormValues,
} from "@repo/schemas/auto-switcher/form";
import { Button, FormControl, FormField, FormItem, FormLabel, Progress, Switch, cn } from "@repo/ui";
import { CircleStop, Power, PowerOff, TriangleAlert } from "lucide-react";
import { HoldControls, type HoldActions } from "./auto-switcher-override-controls";
import { STATUS_ICONS, errorText, formatRemaining, progressText, reasonLabel } from "./auto-switcher-status-text";
import { heldNow, switcherView } from "./auto-switcher-view";
import { SWITCH_ON } from "./setting-row";
import type { Scene } from "./use-obs-websocket";

/** What the page knows live. Leave it out where there is no live status (web-admin). */
export interface LiveSwitcherState {
  status: AutoSwitcherStatus | null;
  /** Whether the status socket is connected. */
  socketConnected: boolean;
  /** OBS's program scene name, used when no frame names the scene on air. */
  currentScene: string | null;
}

// The top of the switcher page. It shows the SAVED config (what the switcher
// runs with): the status line, the scenes with the one on air, hold and
// release. Only the on/off switch shows the form's value; when the two differ
// a quiet line says that a save is needed.
export function StatusBlock({
  form,
  scenes,
  savedRow,
  live,
  obsConnected,
  titleRef,
  onRowChange,
  onSwitchScene,
  onHold,
  onRelease,
}: HoldActions & {
  form: UseFormReturn<AutoSwitcherFormValues>;
  scenes: Scene[];
  /** The saved row: enabled, scenes and the hold. */
  savedRow: AutoSwitcherConfigRowLike | null;
  live?: LiveSwitcherState;
  obsConnected: boolean;
  /** The status title: where focus goes when the button that had it disappears. */
  titleRef: RefObject<HTMLParagraphElement | null>;
  /** A hold or release saved a new row. */
  onRowChange: (row: AutoSwitcherConfigRowLike) => void;
  onSwitchScene?: (sceneName: string) => Promise<void>;
}) {
  const formEnabled = useWatch({ control: form.control, name: "enabled" });
  const saved = defaultsFrom(savedRow);
  const status = live?.status ?? null;
  const [now, setNow] = useState(() => Date.now());
  const [actedAt, setActedAt] = useState(0);
  const [frameAt, setFrameAt] = useState(() => Date.now());
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!saved.enabled) return;
    const id = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(id);
  }, [saved.enabled]);
  useEffect(() => {
    setFrameAt(Date.now());
    setNow(Date.now());
  }, [status]);

  const view = switcherView({
    status,
    socketConnected: live?.socketConnected ?? false,
    now,
    saved: { ...savedRow, ...saved },
    scenes,
    currentScene: live?.currentScene ?? null,
  });
  const [Icon, title, detail]: [ComponentType<{ className?: string }>, string, string | null] = !saved.enabled
    ? [PowerOff, "Auto switcher is off", "Turn it on to switch scenes in OBS when your connection drops."]
    : !live
      ? [Power, "Auto switcher is on", "Live status shows on the streamer's dashboard."]
      : [STATUS_ICONS[view.line.kind], view.line.title, view.line.detail];

  const focusTitle = () => titleRef.current?.focus({ preventScroll: true });
  // The target is the saved first live scene, under OBS's current name.
  const first = scenes.find((s) => s.sceneUuid === saved.live_scenes[0]?.uuid);
  // A missing scene is gone from OBS, so its saved name is the one to show.
  const savedScenes = [
    ...saved.live_scenes,
    { uuid: saved.scene_degraded_uuid, name: saved.scene_degraded_name },
    { uuid: saved.scene_offline_uuid, name: saved.scene_offline_name },
  ];
  const sceneName = (uuid: string) =>
    scenes.find((s) => s.sceneUuid === uuid)?.sceneName ?? savedScenes.find((r) => r.uuid === uuid)?.name ?? null;
  const goBack = live && view.goBack && obsConnected && onSwitchScene && first ? first : null;
  async function goBackNow(sceneName: string) {
    setBusy(true);
    try {
      await onSwitchScene?.(sceneName);
      focusTitle();
    } catch {
      toast.error("Could not switch the scene. Check that OBS is running and try again.");
    } finally {
      setBusy(false);
    }
  }
  // A hold or release here: the saved row knows it before the next frame does.
  function after<R extends Awaited<ReturnType<typeof onRelease>>>(result: R): R {
    if (result.ok) {
      setActedAt(Date.now());
      setNow(Date.now());
      if (result.data) onRowChange(result.data);
    }
    return result;
  }
  const hold: typeof onHold = async (...args) => after(await onHold(...args));
  const release: typeof onRelease = async () => after(await onRelease());
  const progress = live ? progressText(status, now - frameAt) : null;

  return (
    <section className="space-y-4 rounded-xl border bg-card p-4">
      <h2 className="sr-only">Auto switcher</h2>
      <div className="flex items-center gap-3">
        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-muted">
          <Icon className="h-5 w-5" aria-hidden />
        </div>
        <div className="min-w-0 flex-1">
          <p ref={titleRef} tabIndex={-1} className="text-base font-medium outline-none" aria-live="polite">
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
                <span aria-hidden>{field.value ? "On" : "Off"}</span>
              </FormLabel>
              <FormControl>
                <Switch
                  className={SWITCH_ON}
                  checked={field.value}
                  onCheckedChange={field.onChange}
                  aria-label="Auto switcher"
                />
              </FormControl>
            </FormItem>
          )}
        />
      </div>
      {formEnabled !== saved.enabled ? (
        <p className="text-sm text-muted-foreground">{formEnabled ? "Save to turn it on." : "Save to turn it off."}</p>
      ) : null}

      {saved.enabled ? (
        <>
          {view.strip.length > 0 ? (
            <ul className="flex flex-wrap gap-2" aria-label="Scenes">
              {view.strip.map((t) => {
                const onAir = live && t.onAir;
                return (
                  <li
                    key={t.key}
                    className={cn(
                      "min-w-32 flex-1 rounded-lg border px-3 py-2",
                      onAir && "border-foreground ring-1 ring-foreground",
                    )}
                  >
                    <p className="text-xs text-muted-foreground">{t.situation}</p>
                    <p className="flex min-w-0 items-baseline gap-1 text-sm font-medium">
                      <span className="truncate">{t.name}</span>
                      {onAir ? (
                        <span className="shrink-0 text-xs font-normal text-muted-foreground">on air</span>
                      ) : null}
                    </p>
                  </li>
                );
              })}
            </ul>
          ) : null}

          {progress ? (
            <div className="space-y-1">
              <p className="text-sm text-muted-foreground tabular-nums">{progress.text}</p>
              <Progress value={progress.percent} aria-label={progress.text} />
            </div>
          ) : null}

          <HoldControls
            scenes={scenes}
            held={heldNow({ status, row: savedRow, now, actedAt })}
            onHold={hold}
            onRelease={release}
            onFocusLost={focusTitle}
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

          {status ? <QuietLines status={status} now={now} sceneName={sceneName} /> : null}
        </>
      ) : null}
    </section>
  );
}

function QuietLines({
  status,
  now,
  sceneName,
}: {
  status: AutoSwitcherStatus;
  now: number;
  sceneName: (uuid: string) => string | null;
}) {
  const last = status.last_switch;
  const error = status.last_error ? errorText(status.last_error, sceneName) : null;
  return (
    <div className="space-y-1 text-sm text-muted-foreground tabular-nums">
      {status.selected_session?.label ? <p>Watching {status.selected_session.label}</p> : null}
      {status.auto_stop_deadline ? (
        <p className="flex items-center gap-2 text-foreground">
          <CircleStop className="h-4 w-4 shrink-0" aria-hidden />
          The stream stops in {formatRemaining(status.auto_stop_deadline - now)} unless the connection comes back.
        </p>
      ) : null}
      {error ? (
        <p className="flex items-start gap-2 text-destructive" title={error.raw}>
          <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
          Problem: {error.text}
        </p>
      ) : null}
      {last ? (
        <p>
          Last switch at {new Date(last.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}:{" "}
          {last.from_scene ? `${last.from_scene} to ` : ""}
          <span className="font-medium text-foreground">{last.to_scene}</span>, {reasonLabel(last.reason)}.
        </p>
      ) : (
        <p>No switches yet this session.</p>
      )}
    </div>
  );
}
