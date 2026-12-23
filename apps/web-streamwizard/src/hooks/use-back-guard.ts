"use client";

import { useEffect } from "react";
import { createBackGuard, setBackGuard } from "@/lib/back-guard";

/** The part of the Navigation API we use. TypeScript doesn't know it yet, and older browsers don't have it. */
type WithNavigation = { navigation?: { currentEntry: { index: number } | null } };

/**
 * Sends the browser's Back and Forward between two pages of the app through
 * `requestLeave` (from `useUnsavedChangesGuard`) while there is unsaved work.
 * An older browser without the Navigation API can't say which way it went, so
 * there Back just leaves.
 */
export function useBackGuard(isDirty: boolean, requestLeave: (action: () => void) => void): void {
  useEffect(() => {
    const { navigation } = window as WithNavigation;
    if (!isDirty || !navigation) return;
    return setBackGuard(
      createBackGuard(
        { index: () => navigation.currentEntry?.index ?? -1, path: () => window.location.pathname, go: (delta) => window.history.go(delta) },
        requestLeave,
      ),
    );
  }, [isDirty, requestLeave]);
}
