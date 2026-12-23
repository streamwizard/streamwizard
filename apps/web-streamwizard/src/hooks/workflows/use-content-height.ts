"use client";

import { useCallback, useEffect, useRef, useState } from "react";

/**
 * The height of an element's content, kept up to date, so its box can
 * animate to it (a dialog that grows when a list arrives instead of
 * snapping). Attach `ref` to the inner content element. `animating` is true
 * for `durationMs` after each change, so the box can hide its scrollbar
 * while it lags behind the content.
 */
export function useContentHeight(durationMs: number): {
  ref: (element: HTMLElement | null) => void;
  height: number | undefined;
  animating: boolean;
} {
  const [height, setHeight] = useState<number | undefined>(undefined);
  const [animating, setAnimating] = useState(false);
  const previous = useRef<number | undefined>(undefined);

  const ref = useCallback((element: HTMLElement | null) => {
    if (!element) return;
    setHeight(element.offsetHeight);
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setHeight(entry.borderBoxSize[0]?.blockSize ?? element.offsetHeight);
    });
    observer.observe(element);
    // React 19 runs a ref callback's cleanup when the element goes. Forget the height too, so
    // the next mount (the dialog opened again) starts fresh instead of looking like a change.
    return () => {
      observer.disconnect();
      setHeight(undefined);
    };
  }, []);

  useEffect(() => {
    const before = previous.current;
    previous.current = height;
    // The first measurement only sets the size; nothing animates.
    if (height === undefined || before === undefined) {
      setAnimating(false);
      return;
    }
    setAnimating(true);
    const timer = setTimeout(() => setAnimating(false), durationMs);
    return () => clearTimeout(timer);
  }, [height, durationMs]);

  return { ref, height, animating };
}
