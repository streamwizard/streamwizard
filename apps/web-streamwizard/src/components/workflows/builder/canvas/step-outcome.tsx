"use client";

import { Badge, cn, useNow } from "@repo/ui";
import { CircleCheck, CircleMinus, CircleX, RotateCw, Timer } from "lucide-react";
import { useState } from "react";
import { type CardOutcomeEntry, formatCountdown, waitSecondsLeft } from "@/lib/workflows/try-it-outcomes";
import { OutcomeDetails } from "./outcome-details";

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
  const Icon = { ok: CircleCheck, failed: CircleX, skipped: CircleMinus, rescheduled: RotateCw }[entry.outcome];
  const tone = { ok: "text-emerald-500", failed: "text-red-500", skipped: "text-amber-500", rescheduled: "text-amber-500" }[entry.outcome];
  const label = { ok: "Done", failed: "Failed", skipped: "Skipped", rescheduled: "Trying again soon" }[entry.outcome];
  return <Icon className={cn("h-5 w-5 shrink-0", tone)} aria-label={label} />;
}

const BUBBLE: Record<string, { title: string; className: string } | undefined> = {
  failed: { title: "Failed", className: "border-red-500/50 bg-red-950 text-red-100" },
  skipped: { title: "Skipped", className: "border-amber-500/50 bg-amber-950 text-amber-100" },
  rescheduled: { title: "Trying again soon", className: "border-amber-500/50 bg-amber-950 text-amber-100" },
};

/** Whether a card shows a note beside it; the canvas lifts those cards over their neighbours. */
export function showsOutcomeBubble(entry: CardOutcomeEntry | undefined): boolean {
  return !!entry && (BUBBLE[entry.outcome] !== undefined || (entry.outcome === "ok" && !!entry.message));
}

type StepOutcomeBubbleProps = { entry: CardOutcomeEntry; besideRemove: boolean; stepName: string; stepHelp?: string };

/**
 * A note beside the card when the step didn't just work (failed, skipped,
 * retrying), or when it says what it chose ("Took path: Big raid"). It sits
 * to the right so it never covers the lines between steps. A click opens the details.
 */
export function StepOutcomeBubble({ entry, besideRemove, stepName, stepHelp }: StepOutcomeBubbleProps) {
  const [open, setOpen] = useState(false);
  if (!showsOutcomeBubble(entry)) return null;
  const tone = BUBBLE[entry.outcome];
  const message = entry.message ?? (entry.outcome === "failed" ? "This step didn't work." : null);

  return (
    <>
      <button
        type="button"
        // nodrag/nopan: a click here opens the details instead of moving the canvas.
        className={cn(
          "nodrag nopan absolute top-1/2 left-full z-10 w-56 -translate-y-1/2 cursor-pointer rounded-lg border px-3 py-2 text-left text-xs shadow-lg transition-colors hover:brightness-125",
          besideRemove ? "ml-14" : "ml-3",
          tone?.className ?? "bg-popover text-popover-foreground",
        )}
        onClick={(e) => {
          e.stopPropagation();
          setOpen(true);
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
      <OutcomeDetails entry={entry} stepName={stepName} stepHelp={stepHelp} open={open} onOpenChange={setOpen} />
    </>
  );
}
