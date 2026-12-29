"use client";

import { useRef } from "react";

/**
 * Brings the keyboard back to where a window was opened from. A window opened
 * from a menu can't do that itself: the menu item it came from is gone by then,
 * so it goes to the button of that menu.
 */
export function useReturnFocus() {
  const from = useRef<HTMLElement | null>(null);
  return {
    remember: () => {
      const active = document.activeElement as HTMLElement | null;
      const buttonId = active?.closest('[role="menu"]')?.getAttribute("aria-labelledby");
      from.current = buttonId ? document.getElementById(buttonId) : active;
    },
    /** After the window's own try, and only when that left the focus nowhere. */
    giveBack: () => {
      setTimeout(() => {
        if (document.activeElement === document.body) from.current?.focus();
      }, 50);
    },
  };
}
