"use client";

import { useCallback, useEffect, useState } from "react";
import { useActionTransition } from "@/hooks/use-action-transition";

/** Longer than a slow page takes. After this the page may never come. */
export const REPLACEMENT_WAIT_MS = 10_000;

export interface Replacement {
  /** Going back to what is on the site, taking that back, or taking over what an agent proposed. */
  what: "discard" | "undo" | "proposal";
  /** The post's lock version once the server has the other text. Null until it says so. */
  stored: number | null;
  /** It takes so long that the person needs a way out. */
  late: boolean;
}

/**
 * Runs `job`, which returns the post's new lock version, or null when it
 * changed nothing and said why. `job` that throws counts as null too.
 */
export type ReplaceDraft = (what: Replacement["what"], job: () => Promise<number | null>) => void;

/**
 * The time between asking the server to replace a draft and having an editor
 * on the new text. `open` starts loading that. Whoever shows `replacement`
 * keeps the old text out of reach meanwhile (ReplacingDialog).
 */
export function useDraftReplacement(open: (lockVersion: number) => void) {
  const [replacement, setReplacement] = useState<Replacement | null>(null);
  const [, start] = useActionTransition();

  useEffect(() => {
    if (!replacement || replacement.late) return;
    const timer = setTimeout(() => setReplacement({ ...replacement, late: true }), REPLACEMENT_WAIT_MS);
    return () => clearTimeout(timer);
  }, [replacement]);

  const replace = useCallback<ReplaceDraft>(
    (what, job) => {
      // Not in the transition: that would only show it once the job is done.
      setReplacement({ what, stored: null, late: false });
      start(async () => {
        let stored: number | null = null;
        try {
          stored = await job();
        } finally {
          setReplacement(stored === null ? null : { what, stored, late: false });
        }
        if (stored !== null) open(stored);
      });
    },
    [open, start],
  );
  return { replacement, replace, finish: () => setReplacement(null) };
}
