"use client";

import { useEffect, useEffectEvent } from "react";

const RETRY_MS = 30_000;
/** Focus and visibilitychange fire together. */
const FOCUS_GAP_MS = 1_000;

/** While `waiting`, runs `retry` when the tab gets focus and every 30 seconds. */
export function useSignInRetry(waiting: boolean, retry: () => void) {
  const run = useEffectEvent(retry);

  useEffect(() => {
    if (!waiting) return;
    let last = 0;
    const onFocus = () => {
      if (document.visibilityState !== "visible" || Date.now() - last < FOCUS_GAP_MS) return;
      last = Date.now();
      run();
    };
    const timer = setInterval(() => run(), RETRY_MS);
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onFocus);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onFocus);
    };
  }, [waiting]);
}
