"use client";

import { useState } from "react";
import { Button } from "@repo/ui";
import { toast } from "sonner";
import { resetIngestDelay } from "@/actions/irl/reset-delay";
import { LiveStat } from "@/components/irl/live-stat";
import { guardRequest } from "@/lib/actions/guard-request";

function seconds(ms: number): string {
  return `${(ms / 1000).toFixed(1)} s`;
}

/**
 * The delay a stream has now, and a button that puts it back to where it
 * started. The next sample of the stream shows the new delay.
 */
export function IngestDelay({ delayMs, startMs }: { delayMs: number; startMs: number }) {
  const [resetting, setResetting] = useState(false);
  const atStart = delayMs === startMs;
  const off = resetting || atStart;

  const reset = async () => {
    if (off) return;
    setResetting(true);
    const answer = await guardRequest(resetIngestDelay);
    setResetting(false);
    if (answer?.error) toast.error(answer.error);
  };

  return (
    <div className="col-span-2 flex flex-wrap items-end gap-x-4 gap-y-2">
      <LiveStat label="Delay" value={atStart ? seconds(delayMs) : `${seconds(delayMs)} (start ${seconds(startMs)})`} />
      <Button
        size="sm"
        variant="outline"
        className="h-11 aria-disabled:pointer-events-none aria-disabled:opacity-50 md:h-8"
        aria-label={`Reset delay to ${seconds(startMs)}`}
        // Not `disabled`: it goes off by using it, and the keyboard would lose its place.
        aria-disabled={off}
        onClick={() => void reset()}
      >
        Reset delay
      </Button>
    </div>
  );
}
