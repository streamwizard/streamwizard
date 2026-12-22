"use client";

import { useEffect, useState } from "react";
import type { AutoSwitcherStatus } from "@repo/schemas/auto-switcher/auto-switcher";
// The subpaths, not the package root: the home page shows this strip and would
// get the whole settings form with it.
import { STATUS_ICONS, type StatusTextInput } from "@repo/obs-web/auto-switcher-status-text";
import { switcherView, type SavedScenes } from "@repo/obs-web/auto-switcher-view";
import { Badge } from "@repo/ui";
import { PowerOff } from "lucide-react";

// One-line "what is the switcher doing right now", so a settings change on the
// phone can be judged against live behaviour. Same words and icons as the
// dashboard's status block (statusText).

/** What the strip reads of a status frame; the website's mocks send only this. */
export type StripStatus = StatusTextInput & Partial<Pick<AutoSwitcherStatus, "armed" | "last_switch">>;

function agoLabel(at: number, now: number): string {
  const seconds = Math.max(0, Math.round((now - at) / 1000));
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  return `${Math.round(minutes / 60)}h ago`;
}

function Strip({
  icon: Icon,
  children,
}: {
  icon: React.ComponentType<{ className?: string }>;
  children: React.ReactNode;
}) {
  return (
    <div className="flex items-center gap-3 rounded-2xl border bg-card px-4 py-3">
      <Icon className="h-4 w-4 shrink-0" aria-hidden />
      {children}
    </div>
  );
}

export function SwitcherStatusStrip({
  status,
  enabled,
  socketConnected = true,
  saved = {},
  scenes = [],
  currentScene = null,
}: {
  status: StripStatus | null;
  enabled: boolean;
  /** Without a frame these say what is known from OBS itself, as on the dashboard. */
  socketConnected?: boolean;
  saved?: SavedScenes;
  scenes?: readonly { sceneUuid: string; sceneName: string }[];
  currentScene?: string | null;
}) {
  // Re-render once a second so "switched 12s ago" and hold countdowns stay
  // honest between the engine's 5s frames.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!status) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [status]);

  if (!enabled) {
    return (
      <Strip icon={PowerOff}>
        <p className="text-sm text-muted-foreground">Auto switcher is off. Turn it on from the dashboard.</p>
      </Strip>
    );
  }

  const { line } = switcherView({ status, socketConnected, now, saved, scenes, currentScene });
  const last = status?.last_switch;
  return (
    <Strip icon={STATUS_ICONS[line.kind]}>
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium" aria-live="polite">
          {line.title}
        </p>
        {last ? (
          <p className="truncate text-xs tabular-nums text-muted-foreground">
            Switched to {last.to_scene} {agoLabel(last.at, now)}
          </p>
        ) : !status && line.detail ? (
          <p className="text-xs text-muted-foreground">{line.detail}</p>
        ) : null}
      </div>
      {status && status.armed === false ? (
        <Badge variant="outline" className="shrink-0">
          Standby
        </Badge>
      ) : null}
    </Strip>
  );
}
