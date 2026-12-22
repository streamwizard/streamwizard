"use client";

import { useEffect, useRef, useState, type ComponentProps } from "react";
import { frameBox, type PreviewSize } from "@/lib/cms/editor/preview-size";

interface SizedFrameProps extends ComponentProps<"iframe"> {
  title: string;
  size: PreviewSize;
  /** Another one loads the page again. Another size doesn't. */
  load: string;
}

/** A frame that fills the space it gets, at the width of the screen it stands for. */
export function SizedFrame({ title, size, load, ...frame }: SizedFrameProps) {
  const space = useRef<HTMLDivElement>(null);
  const [pane, setPane] = useState<{ width: number; height: number } | null>(null);
  useEffect(() => {
    if (!space.current) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setPane({ width: entry.contentRect.width, height: entry.contentRect.height });
    });
    observer.observe(space.current);
    return () => observer.disconnect();
  }, []);

  const box = frameBox(size, pane);
  return (
    <div ref={space} className="relative min-h-0 w-full flex-1 overflow-clip rounded-lg border bg-muted">
      <iframe
        key={load}
        {...frame}
        title={title}
        className="absolute top-0 left-0 size-full origin-top-left bg-background"
        style={
          box ? { width: box.width, height: box.height, left: box.left, transform: `scale(${box.scale})` } : undefined
        }
      />
    </div>
  );
}
