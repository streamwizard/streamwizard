"use client";

import { useCallback, useTransition } from "react";
import { guardRequest } from "@/lib/actions/guard-request";

/**
 * `useTransition` for code that calls server actions. A plain transition hands
 * a failed request to the nearest error boundary, which replaces the page.
 * This one shows a toast (`lostAnswer`, see `guardRequest`) and leaves the
 * page as it was.
 */
export function useActionTransition(): [boolean, (job: () => Promise<void>, lostAnswer?: string) => void] {
  const [pending, startTransition] = useTransition();
  const start = useCallback(
    (job: () => Promise<void>, lostAnswer?: string) =>
      startTransition(async () => {
        await guardRequest(job, lostAnswer);
      }),
    [],
  );
  return [pending, start];
}
