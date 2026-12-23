"use client";

import { useState } from "react";
import { toast } from "sonner";
import type { AutoSwitcherStatus } from "@repo/schemas/auto-switcher/auto-switcher";
import { Button, Card, CardContent } from "@repo/ui";
import { CirclePause, Hand, Loader2, Repeat } from "lucide-react";
import type { Scene } from "@repo/obs-web";
import { switcherView } from "@repo/obs-web/auto-switcher-view";
import { defaultsFrom } from "@repo/schemas/auto-switcher/form";
import type { AutoSwitcherConfigRow } from "@repo/supabase/queries/irl/auto-switcher";
import { useSwitcherStatus } from "@/hooks/obs/switcher-status-context";
import { clearSceneOverride } from "@/actions/irl/auto-switcher";
import { guardRequest } from "@/lib/actions/guard-request";

// A deck tap just wrote the override, so the engine's last status frame may
// predate it. Frames arrive every ~5s; only trust the live status again after
// this many fresh frames since the tap.
const FRAMES_UNTIL_STATUS_TRUSTED = 2;

interface AutoSwitcherHoldCardProps {
  enabled: boolean;
  /** The saved config, OBS's scenes and the scene on air: they name the scene in the pause line. */
  config: AutoSwitcherConfigRow | null;
  scenes: Scene[];
  currentScene: string | null;
  canInteract: boolean;
  /** Last override state known locally: seeded from the config row, updated on deck taps/release. */
  heldScene: string | null;
  /** Changes on every deck hold/release action (0 = none this session). */
  heldAt: number;
  onReleased: () => void;
}

/**
 * Compact deck variant of the dashboard's "Hold a scene" controls. The deck
 * has no scene/duration pickers: tapping a scene IS the hold, so this card
 * only shows the switcher state and offers the release action.
 */
export function AutoSwitcherHoldCard({
  enabled,
  config,
  scenes,
  currentScene,
  canInteract,
  heldScene,
  heldAt,
  onReleased,
}: AutoSwitcherHoldCardProps) {
  const { status, connected } = useSwitcherStatus();
  const [busy, setBusy] = useState(false);
  // Count status frames seen since the last deck action (adjust-state-during-
  // render pattern; frames are distinguished by object identity).
  const [sync, setSync] = useState<{ actionAt: number; frames: number; lastFrame: AutoSwitcherStatus | null }>({
    actionAt: heldAt,
    frames: 0,
    lastFrame: null,
  });
  if (sync.actionAt !== heldAt) {
    setSync({ actionAt: heldAt, frames: 0, lastFrame: status });
  } else if (status && status !== sync.lastFrame) {
    setSync({ actionAt: sync.actionAt, frames: sync.frames + 1, lastFrame: status });
  }

  if (!enabled) return null;

  // Live engine status is the truth, except right after a deck action (frames
  // may predate the write) or when the status feed is down entirely.
  const statusTrusted = status != null && (heldAt === 0 || sync.frames >= FRAMES_UNTIL_STATUS_TRUSTED);
  const override = statusTrusted ? status.override : heldScene ? { scene_name: heldScene } : null;
  const held = override != null;
  // Paused because the user picked a scene the switcher does not manage: say
  // so, from a trusted frame only (the same rule as the dashboard).
  // The pause line does not use the clock, so no time is passed.
  const view = switcherView({
    status: statusTrusted ? status : null,
    socketConnected: connected,
    now: 0,
    saved: defaultsFrom(config),
    scenes,
    currentScene,
  });
  const paused = !held && view.goBack ? view.line : null;

  async function release() {
    setBusy(true);
    const result = await guardRequest(
      () => clearSceneOverride(),
      "We didn't get an answer, so your scene may still be held. Check your connection, then try again.",
    );
    setBusy(false);
    if (!result) return;
    if (result.ok) {
      toast.success("Released. The switcher takes over again.");
      onReleased();
    } else {
      toast.error(result.error ?? "Could not clear the override");
    }
  }

  return (
    <Card>
      <CardContent className="space-y-3 py-4">
        <div className="flex items-center gap-3">
          {held ? (
            <Hand className="h-4 w-4 shrink-0" aria-hidden />
          ) : paused ? (
            <CirclePause className="h-4 w-4 shrink-0" aria-hidden />
          ) : (
            <Repeat className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
          )}
          <div className="min-w-0 flex-1">
            {held ? (
              <>
                <p className="truncate text-sm font-medium">Holding {override.scene_name ?? "this scene"}</p>
                <p className="text-xs text-muted-foreground">Auto switching is paused.</p>
              </>
            ) : paused ? (
              <>
                <p className="text-sm font-medium">{paused.title}</p>
                <p className="text-xs text-muted-foreground">{paused.detail}</p>
              </>
            ) : (
              <p className="text-sm text-muted-foreground">Auto switching is on. Tap a scene to hold it.</p>
            )}
          </div>
        </div>
        {held && (
          <Button variant="outline" className="h-12 w-full rounded-xl" onClick={release} disabled={!canInteract || busy}>
            {busy ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : <Repeat className="h-4 w-4 mr-2" />}
            Release
          </Button>
        )}
        {!status && !connected && (
          <p className="text-xs text-muted-foreground">Live status unavailable. Showing the last known state.</p>
        )}
      </CardContent>
    </Card>
  );
}
