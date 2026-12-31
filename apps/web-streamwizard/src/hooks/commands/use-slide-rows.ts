"use client";

import { type RefObject, useLayoutEffect, useRef } from "react";

const TIMING = { duration: 250, easing: "cubic-bezier(0.2, 0, 0, 1)" };

/** Slides the rows of a table to their new place when their order changes. `order` is their keys. */
export function useSlideRows(order: readonly string[]): RefObject<HTMLTableSectionElement | null> {
  const body = useRef<HTMLTableSectionElement>(null);
  const before = useRef<{ order: string; width: number; tops: Map<Element, number> } | null>(null);
  const now = order.join(" ");

  useLayoutEffect(() => {
    if (!body.current) return;
    const rows = [...body.current.children].filter((row) => row instanceof HTMLElement);
    const last = before.current;
    const { offsetWidth: width } = body.current;
    const tops = new Map<Element, number>(rows.map((row) => [row, row.offsetTop]));
    before.current = { order: now, width, tops };
    // In a window with another width every row moved, and not because of the order.
    if (!last || last.order === now || last.width !== width || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    for (const row of rows) {
      const moved = (last.tops.get(row) ?? row.offsetTop) - row.offsetTop;
      if (moved !== 0) row.animate([{ transform: `translateY(${moved}px)` }, { transform: "none" }], TIMING);
    }
  });

  return body;
}
