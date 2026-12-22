"use client";

import { useIsMac } from "@repo/ui";

/**
 * What the `"Mod"` token in a shortcut renders as: Cmd on a Mac, Ctrl anywhere
 * else. The platform is only known in the browser, so the server and the
 * first client render both say Ctrl and the Mac label lands on hydration.
 */
export function useModKeyLabel(): "Cmd" | "Ctrl" {
  return useIsMac() ? "Cmd" : "Ctrl";
}
