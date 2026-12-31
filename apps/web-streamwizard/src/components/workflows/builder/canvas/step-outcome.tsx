"use client";

import { Badge, cn, useNow } from "@repo/ui";
import { useCallback, useEffect, useRef, useState } from "react";
import { CircleCheck, CircleMinus, CircleX, RotateCw, Timer } from "lucide-react";
import { type CardOutcomeEntry, formatCountdown, waitSecondsLeft } from "@/lib/workflows/try-it-outcomes";

/** The status at the right of a card during Try it: a check, a skip or fail mark, or a Wait's countdown. */
export function StepOutcomeMark({ entry, waitSeconds }: { entry: CardOutcomeEntry; waitSeconds?: number }) {
  const counting = entry.outcome === "waiting" && waitSeconds !== undefined;
  const now = useNow(counting);

  if (entry.outcome === "waiting") {
    return (
      <Badge variant="secondary" className="shrink-0 gap-1 bg-blue-500/15 font-mono text-blue-500 tabular-nums">
        <Timer className="h-3 w-3" />
        {counting ? formatCountdown(waitSecondsLeft(waitSeconds, entry.at, now)) : "Waiting"}
      </Badge>
    );
  }
  return <OutcomeIcon outcome={entry.outcome} />;
}

const OUTCOME_ICON = {
  ok: { Icon: CircleCheck, tone: "text-emerald-500", label: "Done" },
  failed: { Icon: CircleX, tone: "text-red-500", label: "Failed" },
  skipped: { Icon: CircleMinus, tone: "text-amber-500", label: "Skipped" },
  rescheduled: { Icon: RotateCw, tone: "text-amber-500", label: "Trying again soon" },
} as const;

/** A finished step's outcome as an icon: a check, a cross, a skip or retry mark. */
export function OutcomeIcon({ outcome, className }: { outcome: string; className?: string }) {
  const mark = OUTCOME_ICON[outcome as keyof typeof OUTCOME_ICON] ?? OUTCOME_ICON.skipped;
  return <mark.Icon className={cn("h-5 w-5 shrink-0", mark.tone, className)} aria-label={mark.label} />;
}

const BUBBLE: Record<string, { title: string; className: string } | undefined> = {
  failed: { title: "Failed", className: "border-red-500/50 bg-red-950 text-red-100" },
  skipped: { title: "Skipped", className: "border-amber-500/50 bg-amber-950 text-amber-100" },
  rescheduled: { title: "Trying again soon", className: "border-amber-500/50 bg-amber-950 text-amber-100" },
};

function showsOutcomeBubble(entry: CardOutcomeEntry): boolean {
  return BUBBLE[entry.outcome] !== undefined || (entry.outcome === "ok" && !!entry.message);
}

/** Whether a card can have a note beside it; the canvas lifts those cards over their neighbours. */
export function hasNoteBeside(entry: CardOutcomeEntry | undefined): boolean {
  return !!entry && (entry.outcome === "waiting" || showsOutcomeBubble(entry));
}

/** Where a note sits: right of the card, and past its remove button. */
const noteClass = (besideRemove: boolean) =>
  cn("animate-in fade-in absolute top-1/2 left-full z-10 w-56 -translate-y-1/2 rounded-lg border px-3 py-2 text-left shadow-lg", besideRemove ? "ml-14" : "ml-3");

/** Says something about a step for as long as it waits. */
export function WaitingNote({ text, besideRemove }: { text: string; besideRemove: boolean }) {
  return (
    <p className={cn(noteClass(besideRemove), "bg-popover text-popover-foreground text-sm")} data-record="true">
      {text}
    </p>
  );
}

type StepOutcomeBubbleProps = { entry: CardOutcomeEntry; besideRemove: boolean; onOpen(): void };

/**
 * A note beside the card when the step didn't just work (failed, skipped,
 * retrying), or when it says what it chose ("Took path: Big raid"). It sits
 * to the right so it never covers the lines between steps. A click opens the
 * step details window; it hides itself after a while (useAutoHide).
 */
/** How long a note stays up on its own, and after the pointer leaves it. */
const NOTE_SHOW_MS = 10_000;
const NOTE_AFTER_HOVER_MS = 3_000;

/** Hides the note after a while, but never while the pointer is on it. A new outcome shows it again. */
function useAutoHide(shownAt: number) {
  // The outcome whose note is hidden, so a new one shows from its first paint.
  const [hiddenFor, setHiddenFor] = useState<number | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stop = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  }, []);
  const start = useCallback(
    (ms: number) => {
      stop();
      timer.current = setTimeout(() => setHiddenFor(shownAt), ms);
    },
    [stop, shownAt],
  );
  useEffect(() => {
    start(NOTE_SHOW_MS);
    return stop;
  }, [start, stop]);
  return { visible: hiddenFor !== shownAt, onMouseEnter: stop, onMouseLeave: () => start(NOTE_AFTER_HOVER_MS) };
}

export function StepOutcomeBubble({ entry, besideRemove, onOpen }: StepOutcomeBubbleProps) {
  const { visible, onMouseEnter, onMouseLeave } = useAutoHide(entry.at);
  if (!visible || !showsOutcomeBubble(entry)) return null;
  const tone = BUBBLE[entry.outcome];
  const message = entry.message ?? (entry.outcome === "failed" ? "This step didn't work." : null);

  return (
    <button
      type="button"
      // nodrag/nopan: a click here opens the details instead of moving the canvas.
      className={cn(
        noteClass(besideRemove),
        "nodrag nopan cursor-pointer text-xs transition-colors hover:brightness-125",
        tone?.className ?? "bg-popover text-popover-foreground",
      )}
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
      onClick={(e) => {
        e.stopPropagation();
        onOpen();
      }}
    >
      {tone && (
        <p className="font-medium" data-record="true">
          {tone.title}
        </p>
      )}
      {/* Engine text can carry the streamer's own words (path names), so replay masks it. */}
      {message && <p className="line-clamp-3 opacity-90">{message}</p>}
      <p className="mt-1 text-[11px] underline opacity-70" data-record="true">
        More info
      </p>
    </button>
  );
}
