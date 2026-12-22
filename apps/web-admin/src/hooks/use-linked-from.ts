"use client";

import { useEffect, useState } from "react";
import { linkedFromAction } from "@/actions/cms/links";
import type { LinkedFrom } from "@/lib/cms/publish/linked-from";

/** Taking a post down never waits longer than this for the lookup. */
const GIVE_UP_MS = 5_000;

/** Which posts link to this one, looked up when the component shows. `linked` stays null when that failed. */
export function useLinkedFrom(contentId: string): { checking: boolean; linked: LinkedFrom | null; retry: () => void } {
  const [attempt, setAttempt] = useState(0);
  const [answer, setAnswer] = useState<{ attempt: number; linked: LinkedFrom | null } | null>(null);

  useEffect(() => {
    let stale = false;
    const finish = (linked: LinkedFrom | null) => {
      if (!stale) setAnswer({ attempt, linked });
    };
    const timer = setTimeout(() => finish(null), GIVE_UP_MS);
    void linkedFromAction(contentId)
      .catch(() => null)
      .then((result) => {
        clearTimeout(timer);
        finish(result?.linked ?? null);
      });
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [contentId, attempt]);

  const current = answer?.attempt === attempt ? answer : null;
  return { checking: !current, linked: current?.linked ?? null, retry: () => setAttempt((n) => n + 1) };
}
