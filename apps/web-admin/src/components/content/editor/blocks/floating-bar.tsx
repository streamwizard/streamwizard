"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { autoUpdate, computePosition, flip, hide, offset, shift, type Placement } from "@floating-ui/dom";
import type { Editor } from "@tiptap/react";
import { Kbd } from "@repo/ui";

// A bar beside the thing the caret is in: a table, a link. Unlike the menu
// over a selection it can be used from the keyboard: Alt+F10 goes to it, the
// arrow keys move inside it and Esc goes back to the text.

const GAP = 6;
const EDGE = 8;

/** The formatting toolbar sticks to the top of the screen. A bar stays below it. */
function toolbarBottom(): number {
  const toolbar = document.querySelector("[data-editor-toolbar]");
  return Math.max(0, toolbar?.getBoundingClientRect().bottom ?? 0) + EDGE;
}

/**
 * Holds an editor's bars, and shows them while the writer is in the text or in
 * one of the bars, a menu it opened included. Focus is nowhere for a moment on
 * its way from one to the other, so this looks a tick later.
 */
export function FloatingBars({ editor, children }: { editor: Editor; children: React.ReactNode }) {
  const inBar = useRef(false);
  const timer = useRef(0);
  const [inUse, setInUse] = useState(() => editor.isFocused);
  const check = useCallback(() => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setInUse(!editor.isDestroyed && (editor.isFocused || inBar.current)));
  }, [editor]);
  useEffect(() => {
    check();
    editor.on("focus", check);
    editor.on("blur", check);
    return () => {
      editor.off("focus", check);
      editor.off("blur", check);
      window.clearTimeout(timer.current);
    };
  }, [editor, check]);
  // React sends these up from a menu too, although that sits elsewhere in the page.
  const onFocus = () => {
    inBar.current = true;
    check();
  };
  const onBlur = () => {
    inBar.current = false;
    check();
  };
  return (
    <div className="contents" onFocus={onFocus} onBlur={onBlur}>
      {inUse && children}
    </div>
  );
}

/** Alt+F10 on the element around the editor and its bars: to the first bar, or from one to the next. */
export function focusFloatingBar(event: React.KeyboardEvent<HTMLElement>) {
  if (event.key !== "F10" || !event.altKey) return;
  const bars = [...event.currentTarget.querySelectorAll<HTMLElement>("[data-floating-bar]")];
  if (bars.length === 0) return;
  event.preventDefault();
  const current = bars.findIndex((bar) => bar.contains(document.activeElement));
  bars[(current + 1) % bars.length]!.querySelector<HTMLElement>("button, a")?.focus();
}

export function FloatingBar({
  editor,
  label,
  anchor,
  placement,
  children,
}: {
  editor: Editor;
  label: string;
  /** Finds what the bar belongs to. Asked again each time, because the editor can redraw it. */
  anchor: () => Element | null;
  placement: Placement;
  children: React.ReactNode;
}) {
  const bar = useRef<HTMLDivElement>(null);
  const find = useRef(anchor);
  useEffect(() => {
    find.current = anchor;
  });

  useEffect(() => {
    const element = bar.current;
    if (!element) return;
    const reference = {
      getBoundingClientRect: () => (find.current() ?? editor.view.dom).getBoundingClientRect(),
      contextElement: editor.view.dom,
    };
    const place = () => {
      if (editor.isDestroyed) return;
      const padding = { top: toolbarBottom(), bottom: EDGE, left: EDGE, right: EDGE };
      void computePosition(reference, element, {
        placement,
        middleware: [
          offset(GAP),
          flip({ padding, fallbackAxisSideDirection: "none" }),
          // Down as well as sideways: a table taller than the screen keeps its bar.
          shift({ padding, crossAxis: true }),
          hide({ padding }),
        ],
      }).then(({ x, y, middlewareData }) => {
        element.style.left = `${x}px`;
        element.style.top = `${y}px`;
        element.style.visibility = middlewareData.hide?.referenceHidden ? "hidden" : "visible";
      });
    };
    const stop = autoUpdate(reference, element, place);
    editor.on("transaction", place);
    return () => {
      stop();
      editor.off("transaction", place);
    };
  }, [editor, placement]);

  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    // Keys in a menu the bar opened belong to that menu.
    if (!event.currentTarget.contains(event.target as Node)) return;
    if (event.key === "Escape") {
      event.preventDefault();
      editor.commands.focus(null, { scrollIntoView: false });
      return;
    }
    const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
    if (step === 0) return;
    event.preventDefault();
    const items = [...event.currentTarget.querySelectorAll<HTMLElement>("button, a")];
    const next = items.indexOf(document.activeElement as HTMLElement) + step;
    items[(next + items.length) % items.length]?.focus();
  };

  return (
    <div
      ref={bar}
      role="toolbar"
      aria-label={label}
      aria-keyshortcuts="Alt+F10"
      data-floating-bar
      // Out of sight until it is placed.
      style={{ visibility: "hidden" }}
      className="absolute left-0 top-0 z-[4] flex w-max max-w-[calc(100vw-1rem)] items-center gap-0.5 rounded-lg border bg-popover p-1 shadow-md"
      onKeyDown={onKeyDown}
    >
      {children}
      <Kbd className="mx-1 hidden md:inline-flex" title="Alt+F10 moves between the text and this bar" aria-hidden>
        Alt F10
      </Kbd>
    </div>
  );
}
