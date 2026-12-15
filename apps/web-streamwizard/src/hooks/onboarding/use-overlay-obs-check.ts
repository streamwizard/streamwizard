"use client";

import { useCallback, useEffect, useState } from "react";
import { z } from "zod";

export type ObsCheckState = "waiting" | "loaded" | "gave-up";

// Every 2 s while the OBS step is on screen: the streamer is pasting the link
// into OBS right now and the tick should land within seconds of it working.
// It is one primary-key read for one user, it stops the moment the overlay
// loads, and it gives up after 15 minutes (or 3 failed checks in a row) until
// the streamer asks to check again.
const INTERVAL_MS = 2_000;
const MAX_WAIT_MS = 15 * 60_000;
const MAX_FAILURES = 3;

const responseSchema = z.object({ loaded: z.boolean() });

async function fetchLoaded(sceneId: string): Promise<boolean | null> {
  try {
    const res = await fetch(`/api/onboarding/obs-load?scene=${encodeURIComponent(sceneId)}`, { cache: "no-store" });
    if (!res.ok) return null;
    const parsed = responseSchema.safeParse(await res.json());
    return parsed.success ? parsed.data.loaded : null;
  } catch {
    return null;
  }
}

/** Waits for the overlay to load in OBS. Pass null to not check at all. */
export function useOverlayObsCheck(sceneId: string | null): { state: ObsCheckState; retry: () => void } {
  // Keyed by scene and attempt, so a different overlay or a retry starts out waiting again.
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{ key: string; state: ObsCheckState } | null>(null);
  const key = `${sceneId}:${attempt}`;

  useEffect(() => {
    if (!sceneId) return;
    const setState = (state: ObsCheckState) => setResult({ key: `${sceneId}:${attempt}`, state });
    const startedAt = Date.now();
    let failures = 0;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    async function check() {
      const loaded = await fetchLoaded(sceneId as string);
      if (stopped) return;
      if (loaded) return setState("loaded");
      failures = loaded === null ? failures + 1 : 0;
      if (failures >= MAX_FAILURES || Date.now() - startedAt > MAX_WAIT_MS) return setState("gave-up");
      timer = setTimeout(check, INTERVAL_MS);
    }

    void check();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [sceneId, attempt]);

  const retry = useCallback(() => setAttempt((a) => a + 1), []);
  return { state: result && result.key === key ? result.state : "waiting", retry };
}
