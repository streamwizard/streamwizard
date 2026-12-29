"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import type { AutoSwitcherConfigRowLike } from "@repo/schemas/auto-switcher/form";
import { toast } from "sonner";
import { Button, Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@repo/ui";
import { Hand, Loader2, Repeat } from "lucide-react";
import type { Scene } from "./use-obs-websocket";

const DURATIONS = [
  { label: "15 minutes", value: "15" },
  { label: "1 hour", value: "60" },
  { label: "Until I release it", value: "manual" },
] as const;

export interface HoldActions {
  /**
   * Server actions supplied by the host app. The dashboard acts on the signed-in
   * streamer, web-admin acts on the instance's owner. Same UI, different scope.
   * They never reject: the host turns a request without an answer into an error.
   */
  onHold: (sceneUuid: string, sceneName: string, durationMinutes: number | null) => Promise<HoldResult>;
  onRelease: () => Promise<HoldResult>;
}

/** `data`: the saved row after the hold or release, so the page knows it before the next frame. */
export type HoldResult = { ok: boolean; error?: string; data?: AutoSwitcherConfigRowLike | null };

const TOUCH = "h-11 sm:h-9";

// Hold a scene while the switcher stands down. Releasing (or expiry) hands
// control back to the switcher, which checks the connection before it goes
// back to the live scene.
export function HoldControls({
  scenes,
  held,
  before,
  onHold,
  onRelease,
  onFocusLost,
}: HoldActions & {
  scenes: Scene[];
  /** Whether a hold is on; null when unknown (no live status): both actions show. */
  held: boolean | null;
  /** Buttons shown first in the same row, like "Go back". */
  before?: ReactNode;
  /** The button that had focus is gone and no other takes its place. */
  onFocusLost: () => void;
}) {
  const [open, setOpen] = useState(false);
  const holdRef = useRef<HTMLButtonElement>(null);
  const releaseRef = useRef<HTMLButtonElement>(null);
  // After Hold scene or Release the button pressed disappears: focus the one
  // that takes its place once it renders, else hand it back to the page.
  const [focusNext, setFocusNext] = useState<"hold" | "release" | null>(null);
  useEffect(() => {
    if (!focusNext) return;
    const target = (focusNext === "hold" ? holdRef : releaseRef).current;
    if (target) target.focus({ preventScroll: true });
    else onFocusLost();
    setFocusNext(null);
  }, [focusNext, held, onFocusLost]);
  const [sceneUuid, setSceneUuid] = useState("");
  const [duration, setDuration] = useState("manual");
  const [busy, setBusy] = useState(false);

  async function hold() {
    const scene = scenes.find((s) => s.sceneUuid === sceneUuid);
    if (!scene) return;
    setBusy(true);
    const result = await onHold(scene.sceneUuid, scene.sceneName, duration === "manual" ? null : Number(duration));
    setBusy(false);
    if (result.ok) {
      toast.success(`Holding "${scene.sceneName}". The switcher waits until you release it.`);
      setOpen(false);
      setFocusNext("release");
    } else toast.error(result.error ?? "Could not set the override");
  }

  async function release() {
    setBusy(true);
    const result = await onRelease();
    setBusy(false);
    if (result.ok) {
      toast.success("Released. The switcher takes over again.");
      setFocusNext("hold");
    } else toast.error(result.error ?? "Could not clear the override");
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        {before}
        {held !== true ? (
          <Button
            ref={holdRef}
            type="button"
            variant="outline"
            className={TOUCH}
            aria-expanded={open}
            onClick={() => setOpen((o) => !o)}
          >
            <Hand className="h-4 w-4" aria-hidden />
            Hold a scene
          </Button>
        ) : null}
        {held !== false ? (
          <Button ref={releaseRef} type="button" variant="outline" className={TOUCH} onClick={release} disabled={busy}>
            {busy ? (
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
            ) : (
              <Repeat className="h-4 w-4" aria-hidden />
            )}
            Release
          </Button>
        ) : null}
      </div>
      {open && held !== true ? (
        <div className="flex flex-wrap items-center gap-2">
          <Select value={sceneUuid} onValueChange={setSceneUuid}>
            <SelectTrigger className={`${TOUCH} w-full sm:w-52`} aria-label="Scene to hold">
              <SelectValue placeholder={scenes.length ? "Pick a scene" : "Connect OBS to pick a scene"} />
            </SelectTrigger>
            <SelectContent>
              {scenes.map((scene) => (
                <SelectItem key={scene.sceneUuid} value={scene.sceneUuid}>
                  {scene.sceneName}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select value={duration} onValueChange={setDuration}>
            <SelectTrigger className={`${TOUCH} w-full sm:w-44`} aria-label="How long">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {DURATIONS.map((d) => (
                <SelectItem key={d.value} value={d.value}>
                  {d.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button type="button" className={TOUCH} onClick={hold} disabled={!sceneUuid || busy}>
            {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null}
            Hold scene
          </Button>
        </div>
      ) : null}
    </div>
  );
}
