"use client";

import { useEffect, useState } from "react";
import { checkOverlayInObs } from "@/actions/overlays/onboarding";

export type ObsCheckState = "waiting" | "loaded" | "gave-up";

// Every 5 s while the OBS step is on screen: the streamer is pasting the link
// into OBS right now and the tick should land within seconds of it working.
// It is one primary-key read for one user, it stops the moment the overlay
// loads, and it gives up after 15 minutes (or 3 failed checks in a row).
const INTERVAL_MS = 5_000;
const MAX_WAIT_MS = 15 * 60_000;
const MAX_FAILURES = 3;

/** Waits for the overlay to load in OBS. Pass null to not check at all. */
export function useOverlayObsCheck(sceneId: string | null): ObsCheckState {
  // Keyed by scene, so a different overlay starts out waiting again.
  const [result, setResult] = useState<{ sceneId: string; state: ObsCheckState } | null>(null);

  useEffect(() => {
    if (!sceneId) return;
    const setState = (state: ObsCheckState) => setResult({ sceneId, state });
    const startedAt = Date.now();
    let failures = 0;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    async function check() {
      const { loaded, error } = await checkOverlayInObs(sceneId as string);
      if (stopped) return;
      if (loaded) return setState("loaded");
      failures = error ? failures + 1 : 0;
      if (failures >= MAX_FAILURES || Date.now() - startedAt > MAX_WAIT_MS) return setState("gave-up");
      timer = setTimeout(check, INTERVAL_MS);
    }

    void check();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [sceneId]);

  return result && result.sceneId === sceneId ? result.state : "waiting";
}
