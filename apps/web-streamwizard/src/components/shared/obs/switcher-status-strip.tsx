"use client";

import { useEffect, useState } from "react";
import type { AutoSwitcherStatus } from "@repo/schemas/auto-switcher/auto-switcher";
import { STATUS_ICONS, statusText } from "@repo/obs-web";
import { Badge } from "@repo/ui";
import { Activity, PowerOff } from "lucide-react";

// One-line "what is the switcher doing right now", so a settings change on the
// phone can be judged against live behaviour. Same words and icons as the
// dashboard's status block (statusText).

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

export function SwitcherStatusStrip({ status, enabled }: { status: AutoSwitcherStatus | null; enabled: boolean }) {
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

  if (!status) {
    return (
      <Strip icon={Activity}>
        <p className="text-sm text-muted-foreground">No live status right now. Your settings still save.</p>
      </Strip>
    );
  }

  const line = statusText(status, now);
  return (
    <Strip icon={STATUS_ICONS[line.kind]}>
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium" aria-live="polite">
          {line.title}
        </p>
        {status.last_switch ? (
          <p className="truncate text-xs tabular-nums text-muted-foreground">
            Switched to {status.last_switch.to_scene} {agoLabel(status.last_switch.at, now)}
          </p>
        ) : null}
      </div>
      {!status.armed ? (
        <Badge variant="outline" className="shrink-0">
          Standby
        </Badge>
      ) : null}
    </Strip>
  );
}
