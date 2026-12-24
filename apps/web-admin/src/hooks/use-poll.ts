"use client";

import { useRef } from "react";
import useSWR from "swr";
import { useReportUpToDate } from "@/hooks/use-up-to-date";
import { useRefreshInterval } from "@/providers/refresh-interval-context";

/** Throws on a refused, failed or hanging request: SWR then keeps the last answer and knows that it is old. */
async function fetchJson(url: string) {
  const response = await fetch(url, { signal: AbortSignal.timeout(30_000) });
  if (!response.ok) throw new Error(`${url.split("?")[0]} answered ${response.status}`);
  return response.json();
}

interface PollOptions<T> {
  /** What the server rendered, shown until the first answer. */
  fallbackData?: T;
  /** The shortest time between two requests, for data that changes less often than the header's refresh. */
  atLeastMs?: number;
}

/**
 * Polls an endpoint on the header's refresh interval. When a request fails the
 * last answer stays on screen, the page says "Not up to date", and the next
 * try comes at the same pace. A metrics route that couldn't read all of its
 * sources answers with `incomplete: true`, which counts as not up to date too.
 */
export function usePoll<T>(url: string, { fallbackData, atLeastMs = 0 }: PollOptions<T> = {}) {
  const { interval } = useRefreshInterval();
  const every = Math.max(interval, atLeastMs);
  const retry = useRef<ReturnType<typeof setTimeout>>(undefined);
  const { data, error, isLoading, mutate } = useSWR<T>(url, fetchJson, {
    fallbackData,
    refreshInterval: every,
    // Offline is a failed request here, not a pause nobody sees.
    refreshWhenOffline: true,
    // SWR skips the interval while there is an error, and its own retries end up minutes apart.
    // One retry at a time: coming back to the tab also asks, and must not add a second round.
    onErrorRetry: (_error, _key, _config, revalidate, options) => {
      clearTimeout(retry.current);
      retry.current = setTimeout(() => void revalidate(options), every);
    },
  });
  const upToDate = !error && !(data as { incomplete?: boolean } | undefined)?.incomplete;
  useReportUpToDate(upToDate);

  return { data, isLoading, mutate, upToDate };
}
