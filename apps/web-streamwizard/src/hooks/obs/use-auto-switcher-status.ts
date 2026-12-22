"use client";

import { useEffect, useState } from "react";
import type { AutoSwitcherStatus } from "@repo/schemas/auto-switcher/auto-switcher";
import { withProgress } from "@repo/obs-web/auto-switcher-status-text";
import { supabase } from "@repo/supabase/next/client";
import { env } from "@/lib/env";
import { connectStatusSocket } from "./status-socket";

// The engine heartbeats every 5s while a stream is being watched; if we go
// this long without one, treat the status as stale rather than showing a
// frozen "live" badge.
const STALE_MS = 15_000;

export function useAutoSwitcherStatus(): { status: AutoSwitcherStatus | null; connected: boolean } {
  const [status, setStatus] = useState<AutoSwitcherStatus | null>(null);
  const [connected, setConnected] = useState(false);

  useEffect(() => {
    let staleTimer: ReturnType<typeof setTimeout> | null = null;
    const stop = connectStatusSocket({
      getToken: async () => (await supabase.auth.getSession()).data.session?.access_token ?? null,
      open: (token) =>
        new WebSocket(
          `${env.NEXT_PUBLIC_WS_SERVER_URL}/ws?role=subscriber&token=${encodeURIComponent(token)}&channels=streamwizard.auto_switcher_status`,
        ),
      onConnected: setConnected,
      onMessage: (data) => {
        try {
          const msg = JSON.parse(data) as { type: string; payload: AutoSwitcherStatus };
          if (msg.type !== "streamwizard.auto_switcher_status") return;
          setStatus(withProgress(msg.payload));
          if (staleTimer) clearTimeout(staleTimer);
          staleTimer = setTimeout(() => setStatus(null), STALE_MS);
        } catch {
          // ignore malformed frames
        }
      },
    });
    return () => {
      stop();
      if (staleTimer) clearTimeout(staleTimer);
    };
  }, []);

  return { status, connected };
}
