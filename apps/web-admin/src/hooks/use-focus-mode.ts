"use client";

import { useCallback, useEffect, useEffectEvent, type RefObject } from "react";
import { flushSync } from "react-dom";
import { announce } from "@/lib/cms/editor/announce";
import { keepLine } from "@/lib/cms/editor/keep-line";
import { isShortcut } from "@/lib/cms/shortcuts";

/** What focus mode takes off the screen, apart from parts of the bar. */
const AWAY = "[data-admin-menu], [data-slot=sidebar], [data-side-column]";
const POPUP = "[role=dialog], [role=alertdialog], [role=menu], [role=listbox]";

/** The text the cursor was in, or else the first one. */
function focusText(column: HTMLElement) {
  const texts = [...column.querySelectorAll<HTMLElement>(".ProseMirror")];
  const last = window.getSelection()?.focusNode ?? null;
  (texts.find((text) => text.contains(last)) ?? texts[0])?.focus({ preventScroll: true });
}

/**
 * Turns focus mode on and off, with the text where it was on the screen. It
 * only hides things (globals.css, side-column.tsx), so the menu, the settings
 * and an open preview come back the way they were left. Escape does nothing
 * here: in the text it closes menus and bars, and one press too many would
 * bring everything back.
 */
export function useFocusMode(column: RefObject<HTMLElement | null>, focused: boolean, setFocused: (focused: boolean) => void) {
  const change = useCallback(
    (next: boolean) => {
      if (next === focused || !column.current) return;
      const text = column.current;
      const side = document.querySelector<HTMLElement>("[data-side-column]");
      // Another width would lay out the page in the preview again, and scroll it.
      if (side) side.style.width = next ? `${side.offsetWidth}px` : "";
      const lost = next && document.activeElement?.closest(AWAY);
      keepLine(text, () => flushSync(() => setFocused(next)));
      if (lost) focusText(text);
      announce(next ? "Focus mode on" : "Focus mode off");
    },
    [column, focused, setFocused],
  );

  const onKey = useEffectEvent((event: KeyboardEvent) => {
    if (isShortcut(event, "focus") && !(event.target as Element).closest?.(POPUP)) {
      event.preventDefault();
      change(!focused);
    }
    // The menu's own shortcut would open or close it unseen. In the text it is bold, and that came first.
    if (focused && isShortcut(event, "bold")) event.preventDefault();
  });
  useEffect(() => {
    const listener = (event: KeyboardEvent) => onKey(event);
    // Not on the window: the menu listens there.
    document.addEventListener("keydown", listener);
    return () => document.removeEventListener("keydown", listener);
  }, []);

  return change;
}
