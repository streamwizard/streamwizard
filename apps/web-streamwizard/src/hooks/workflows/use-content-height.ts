"use client";

import { useCallback, useState } from "react";

/**
 * The height of an element's content, kept up to date, so its box can
 * animate to it (a dialog that grows when a list arrives instead of
 * snapping). Attach `ref` to the inner content element.
 */
export function useContentHeight(): { ref: (element: HTMLElement | null) => void; height: number | undefined } {
  const [height, setHeight] = useState<number | undefined>(undefined);
  const ref = useCallback((element: HTMLElement | null) => {
    if (!element) return;
    setHeight(element.offsetHeight);
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setHeight(entry.borderBoxSize[0]?.blockSize ?? element.offsetHeight);
    });
    observer.observe(element);
    // React 19 runs a ref callback's cleanup when the element goes.
    return () => observer.disconnect();
  }, []);
  return { ref, height };
}
