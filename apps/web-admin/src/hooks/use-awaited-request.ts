"use client";

import { useCallback, useState } from "react";
import { guardRequest } from "@/lib/actions/guard-request";

/** The server gives up on its own database calls after 30 seconds, so its own words get here first. */
const ANSWER_LIMIT_MS = 35_000;
/** For work a Cloud OBS node does itself: it stops OBS and saves the owner's settings before it answers. */
export const NODE_WORK_LIMIT_MS = 60_000;

/**
 * For a dialog that waits for a server action: `pending` always ends. A
 * request that fails, or has no answer in time, says so in a toast and gives
 * null.
 */
export function useAwaitedRequest(limitMs = ANSWER_LIMIT_MS): [boolean, <T>(job: () => Promise<T>) => Promise<T | null>] {
  const [pending, setPending] = useState(false);
  const run = useCallback(async <T>(job: () => Promise<T>) => {
    setPending(true);
    try {
      return await guardRequest(job, limitMs);
    } finally {
      setPending(false);
    }
  }, [limitMs]);
  return [pending, run];
}
