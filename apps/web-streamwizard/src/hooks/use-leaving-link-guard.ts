"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { leavingLink } from "@/lib/leaving-link";

/**
 * Sends every link that leaves the page through `requestLeave` (from
 * `useUnsavedChangesGuard`) while there is unsaved work, wherever the link is:
 * the page itself, the sidebar, the user menu. The browser's Back button
 * between two pages of the app is no link and isn't caught.
 */
export function useLeavingLinkGuard(isDirty: boolean, requestLeave: (action: () => void) => void): void {
  const router = useRouter();
  useEffect(() => {
    if (!isDirty) return;
    function onClick(e: MouseEvent) {
      const link = e.target instanceof Element ? e.target.closest<HTMLAnchorElement>("a[href]") : null;
      const to = link && leavingLink(e, link, window.location.href);
      if (!to) return;
      // Next's Link leaves a click alone that was already prevented.
      e.preventDefault();
      requestLeave(() => router.push(to));
    }
    // Capture on window runs before any link's own handler.
    window.addEventListener("click", onClick, true);
    return () => window.removeEventListener("click", onClick, true);
  }, [isDirty, requestLeave, router]);
}
