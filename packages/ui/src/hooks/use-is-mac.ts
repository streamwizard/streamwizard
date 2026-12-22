"use client"

import { useSyncExternalStore } from "react"

/**
 * Whether the keyboard here has ⌘ instead of Ctrl. The same check as
 * ProseMirror's, so the text editors listen for the key we show.
 */
export const isMac = () => /Mac|iP(hone|[oa]d)/.test(navigator.platform)

// The computer doesn't change while a page is open.
const subscribeToNothing = () => () => {}

/**
 * The same for what a component shows. The server doesn't know, so it is false
 * there and while the page hydrates. Text that is on screen from the start
 * changes right after that on a Mac: keep its space the same width.
 */
export function useIsMac(): boolean {
  return useSyncExternalStore(subscribeToNothing, isMac, () => false)
}
