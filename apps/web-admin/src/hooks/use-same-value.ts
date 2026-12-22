"use client";

import { useMemo } from "react";

/**
 * `value` as it was when it last said something else, so a memoised child
 * doesn't render again for a copy with the same contents. Plain data only: it
 * goes through JSON.
 */
export function useSameValue<T>(value: T): T {
  const key = JSON.stringify(value);
  return useMemo(() => JSON.parse(key) as T, [key]);
}
