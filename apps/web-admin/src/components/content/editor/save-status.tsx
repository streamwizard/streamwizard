"use client";

import { useState } from "react";
import { AlertTriangle, Check, Loader2 } from "lucide-react";
import type { AutosaveStatus } from "@/hooks/use-autosave";

const SAVE_STATUS: Record<Exclude<AutosaveStatus, "idle">, string> = {
  saving: "Saving…",
  saved: "Saved",
  error: "Couldn't save · kept on this device",
  retrying: "Couldn't save · kept on this device, trying again",
};

/**
 * Whether the draft is saved, in the bar above the editor. It changes after
 * every pause in the typing, so a screen reader doesn't read it out. It hears
 * two things: that saving stopped working, once and not for every retry, and
 * the message that comes after Ctrl+S, which is a toast.
 */
export function SaveStatus({ status, conflict }: { status: AutosaveStatus; conflict: boolean }) {
  // It lasts until a save works: between two tries the status is "saving".
  const [trouble, setTrouble] = useState(false);
  const now = status === "saving" ? trouble : status === "error" || status === "retrying";
  if (now !== trouble) setTrouble(now);

  return (
    <>
      {/* Always there: a region that comes with its words in it is often not read out. */}
      <span role="status" className="sr-only">
        {now && !conflict && "Couldn't save. Your changes are kept on this device."}
      </span>
      {status !== "idle" && !conflict && (
        <span className="flex min-w-0 items-center gap-1.5 text-xs leading-tight text-muted-foreground [&>svg]:shrink-0">
          {status === "saving" && <Loader2 className="size-3.5 animate-spin" aria-hidden />}
          {status === "saved" && <Check className="size-3.5" aria-hidden />}
          {(status === "error" || status === "retrying") && (
            <AlertTriangle className="size-3.5 text-destructive" aria-hidden />
          )}
          {SAVE_STATUS[status]}
        </span>
      )}
    </>
  );
}
