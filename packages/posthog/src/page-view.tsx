"use client";

import posthog from "posthog-js";
import { usePathname } from "next/navigation";
import { useEffect } from "react";

// The last two in-app paths, for a page that wants to know where the visitor
// came from on a client-side navigation, where document.referrer still names
// the page the tab first loaded from. Memory only.
let currentPath: string | null = null;
let previousPath: string | null = null;

/**
 * The in-app path the visitor was on before `pathname`, or null on the first
 * page of the tab. Safe to call from a child's effect, which runs before
 * PostHogPageView has recorded the new path.
 */
export function getPreviousPathname(pathname: string): string | null {
  return currentPath !== null && currentPath !== pathname ? currentPath : previousPath;
}

export function PostHogPageView() {
  const pathname = usePathname();

  // A page view is a new path. The clips page writes every filter, sort and
  // page number to the query string, and counting each of those as a view put
  // it at the top of "most visited" for the wrong reason. The query string
  // still travels with the view that does count (UTM tags on a landing).
  useEffect(() => {
    if (!pathname) return;
    if (pathname !== currentPath) {
      previousPath = currentPath;
      currentPath = pathname;
    }
    posthog.capture("$pageview", { $current_url: window.location.href });
  }, [pathname]);

  return null;
}
