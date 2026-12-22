"use client";

import { useRef, type KeyboardEvent, type PointerEvent } from "react";
import type { FocusPoint } from "@repo/cms/focus-point";
import { cn } from "@/lib/utils";

const ARROWS: Record<string, FocusPoint> = {
  ArrowLeft: { x: -1, y: 0 },
  ArrowRight: { x: 1, y: 0 },
  ArrowUp: { x: 0, y: -1 },
  ArrowDown: { x: 0, y: 1 },
};

const percent = (value: number) => Math.round(Math.min(100, Math.max(0, value)));

interface FocusPadProps {
  src: string;
  focus: FocusPoint;
  onChange: (focus: FocusPoint) => void;
  /** Of the text that says how it works. */
  describedBy: string;
}

/**
 * An image to point at: click, drag or the arrow keys. Underneath are two
 * ordinary sliders, one for each direction, so a screen reader can read and
 * change it. An arrow key works in its own direction whichever has the focus.
 */
export function FocusPad({ src, focus, onChange, describedBy }: FocusPadProps) {
  const across = useRef<HTMLInputElement>(null);
  const down = useRef<HTMLInputElement>(null);

  const pointAt = (event: PointerEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    onChange({
      x: percent(((event.clientX - box.left) / box.width) * 100),
      y: percent(((event.clientY - box.top) / box.height) * 100),
    });
  };

  const press = (event: KeyboardEvent) => {
    const arrow = ARROWS[event.key];
    if (!arrow) return;
    event.preventDefault();
    const step = event.shiftKey ? 10 : 1;
    onChange({ x: percent(focus.x + arrow.x * step), y: percent(focus.y + arrow.y * step) });
    // The slider that moved is the one a screen reader should read out.
    (arrow.x ? across : down).current?.focus();
  };

  const slider = { min: 0, max: 100, onKeyDown: press, "aria-describedby": describedBy } as const;

  return (
    <div
      className="relative mx-auto w-fit cursor-crosshair touch-none select-none"
      // Keeps the focus on the slider, so the arrow keys work after a click.
      onMouseDown={(event) => event.preventDefault()}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        // The drawer on a phone would take the drag for itself.
        event.stopPropagation();
        event.currentTarget.setPointerCapture(event.pointerId);
        across.current?.focus({ preventScroll: true });
        pointAt(event);
      }}
      onPointerMove={(event) => event.currentTarget.hasPointerCapture(event.pointerId) && pointAt(event)}
    >
      <input
        {...slider}
        type="range"
        ref={across}
        className="peer/across sr-only"
        aria-label="Focus point, left to right"
        aria-valuetext={`${focus.x}% from the left`}
        value={focus.x}
        onChange={(event) => onChange({ ...focus, x: event.target.valueAsNumber })}
      />
      <input
        {...slider}
        type="range"
        ref={down}
        className="peer/down sr-only"
        aria-label="Focus point, top to bottom"
        aria-valuetext={`${focus.y}% from the top`}
        value={focus.y}
        onChange={(event) => onChange({ ...focus, y: event.target.valueAsNumber })}
      />
      {/* eslint-disable-next-line @next/next/no-img-element -- CDN image in an internal tool */}
      <img src={src} alt="" draggable={false} className="block max-h-[45dvh] max-w-full rounded-md bg-muted" />
      <span
        aria-hidden
        style={{ left: `${focus.x}%`, top: `${focus.y}%` }}
        className={cn(
          "pointer-events-none absolute flex size-8 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border-2 border-white bg-black/30 shadow-[0_0_0_2px_rgb(0_0_0/0.6)]",
          "peer-focus-visible/across:outline-3 peer-focus-visible/across:outline-offset-3 peer-focus-visible/across:outline-ring",
          "peer-focus-visible/down:outline-3 peer-focus-visible/down:outline-offset-3 peer-focus-visible/down:outline-ring",
        )}
      >
        <span className="size-1.5 rounded-full bg-white" />
      </span>
    </div>
  );
}
