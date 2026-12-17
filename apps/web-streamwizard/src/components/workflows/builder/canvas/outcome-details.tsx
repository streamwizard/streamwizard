"use client";

import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@repo/ui";
import { OUTCOME_NOTES } from "@repo/workflows/outcome-notes";
import type { CardOutcomeEntry } from "@/lib/workflows/try-it-outcomes";

const OUTCOME_WORDS: Record<CardOutcomeEntry["outcome"], { label: string; next: string }> = {
  ok: { label: "Done", next: "The run carried on with the next step." },
  waiting: { label: "Waiting", next: "The run goes on once the wait is over." },
  skipped: { label: "Skipped", next: "The step didn't do anything, and the run carried on with the next step." },
  rescheduled: { label: "Trying again soon", next: "Twitch asked us to wait. The step runs again by itself." },
  failed: { label: "Failed", next: "The run stopped here. Fix the step and Try it again." },
};

type OutcomeDetailsProps = {
  entry: CardOutcomeEntry;
  stepName: string;
  stepHelp?: string;
  open: boolean;
  onOpenChange(open: boolean): void;
};

/** What happened to a step in the last Try it, opened from the note beside its card. */
export function OutcomeDetails({ entry, stepName, stepHelp, open, onOpenChange }: OutcomeDetailsProps) {
  const note = entry.note ? OUTCOME_NOTES[entry.note] : undefined;
  const words = OUTCOME_WORDS[entry.outcome];

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle data-record="true">{note?.title ?? words.label}</DialogTitle>
          <DialogDescription>
            {/* The step name may be the streamer's own, so it sits apart from our words. */}
            <span>{stepName}</span> · <span data-record="true">{words.label}</span>
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3 text-sm">
          {entry.message && <p className="bg-muted rounded-md border px-3 py-2">{entry.message}</p>}
          {note ? (
            note.body.map((line) => (
              <p key={line} data-record="true">
                {line}
              </p>
            ))
          ) : (
            <>
              <p data-record="true">{words.next}</p>
              {stepHelp && (
                <p className="text-muted-foreground" data-record="true">
                  {stepHelp}
                </p>
              )}
            </>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
