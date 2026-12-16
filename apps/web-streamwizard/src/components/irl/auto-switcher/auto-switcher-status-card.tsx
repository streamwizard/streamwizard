"use client";

import { useEffect, useState, type ComponentType } from "react";
import { toast } from "sonner";
import type { AutoSwitcherStatus } from "@repo/schemas/auto-switcher/auto-switcher";
import { Button, Card, CardContent, CardDescription, CardHeader, CardTitle, Progress } from "@repo/ui";
import {
  Activity,
  CircleCheck,
  CirclePause,
  CircleStop,
  Clock,
  EyeOff,
  Hand,
  Hourglass,
  MonitorOff,
  Settings,
  Shield,
  TriangleAlert,
  WifiOff,
} from "lucide-react";
import { formatRemaining, progressText, reasonLabel, statusText, type StatusKind } from "./status-text";

// Every state has its own icon and words, never colour alone.
const ICONS: Record<StatusKind, ComponentType<{ className?: string }>> = {
  obs_unavailable: MonitorOff,
  unconfigured: Settings,
  privacy: Shield,
  hold: Hand,
  paused: CirclePause,
  blind: EyeOff,
  idle: Clock,
  startup: Hourglass,
  live: CircleCheck,
  degraded: TriangleAlert,
  offline: WifiOff,
};

export interface GoBackScene {
  name: string;
  go: () => Promise<void>;
}

// Live view of what the switcher is doing right now: a line in words, the
// progress toward the next switch, the last switch and the last error.
export function AutoSwitcherStatusCard({
  status,
  enabled,
  goBack,
}: {
  status: AutoSwitcherStatus | null;
  enabled: boolean;
  /** The first live scene, when OBS is connected; null hides "Go back" (shown only after an unmanaged scene). */
  goBack: GoBackScene | null;
}) {
  // Clock for the countdowns (hold, auto stop), driven by an interval so
  // render stays pure.
  const [now, setNow] = useState(() => Date.now());
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(id);
  }, []);

  if (!enabled) return null;

  if (!status) {
    return (
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <Activity className="h-4 w-4" aria-hidden />
            Auto switcher
          </CardTitle>
          <CardDescription>No live status yet. Start streaming and this fills in.</CardDescription>
        </CardHeader>
      </Card>
    );
  }

  const line = statusText(status, now);
  const Icon = ICONS[line.kind];
  const progress = progressText(status.progress);

  async function goBackNow(scene: GoBackScene) {
    setBusy(true);
    try {
      await scene.go();
    } catch {
      toast.error("Could not switch the scene. Check that OBS is running and try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2 text-base">
          <Activity className="h-4 w-4" aria-hidden />
          Auto switcher
          {status.selected_session?.label ? (
            <span className="text-xs font-normal text-muted-foreground">Watching {status.selected_session.label}</span>
          ) : null}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="flex items-start gap-3">
          <Icon className="mt-0.5 h-5 w-5 shrink-0" aria-hidden />
          <div className="min-w-0">
            <p className="text-sm font-medium tabular-nums" aria-live="polite">
              {line.title}
            </p>
            {line.detail ? <p className="text-sm text-muted-foreground tabular-nums">{line.detail}</p> : null}
          </div>
        </div>

        {/* Only after an unmanaged scene: after a manual change the engine sees going back as manual too. */}
        {status.pause_reason === "unmanaged_scene" && line.kind === "paused" && goBack ? (
          <Button size="sm" disabled={busy} onClick={() => goBackNow(goBack)}>
            Go back to {goBack.name}
          </Button>
        ) : null}

        {progress ? (
          <div className="space-y-1">
            <p className="text-xs text-muted-foreground tabular-nums">{progress.text}</p>
            <Progress value={progress.percent} aria-label={progress.text} />
          </div>
        ) : null}

        {status.auto_stop_deadline ? (
          <p className="flex items-center gap-2 text-sm tabular-nums">
            <CircleStop className="h-4 w-4 shrink-0" aria-hidden />
            The stream stops in {formatRemaining(status.auto_stop_deadline - now)} unless the connection comes back.
          </p>
        ) : null}

        {status.last_error ? (
          <p className="flex items-start gap-2 text-sm text-destructive">
            <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
            Problem: {status.last_error}
          </p>
        ) : null}

        {status.last_switch ? (
          <p className="text-xs text-muted-foreground tabular-nums">
            Last switch at {new Date(status.last_switch.at).toLocaleTimeString()}:{" "}
            {status.last_switch.from_scene ? `${status.last_switch.from_scene} to ` : ""}
            <span className="font-medium text-foreground">{status.last_switch.to_scene}</span> (
            {reasonLabel(status.last_switch.reason)}
            {status.last_switch.detail ? `: ${status.last_switch.detail}` : ""}).
          </p>
        ) : (
          <p className="text-xs text-muted-foreground">No switches yet this session.</p>
        )}
      </CardContent>
    </Card>
  );
}
