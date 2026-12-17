"use client";

import { Badge, cn } from "@repo/ui";
import { OUTCOME_NOTES } from "@repo/workflows/outcome-notes";
import { RUN_STATUS, RUN_TIME } from "@/components/workflows/history/run-history";
import type { StepRunEntry } from "@/lib/workflows/step-runs";
import { OutcomeIcon } from "../canvas/step-outcome";

/** One section per run, newest first: when, test or live, what the step did and what it gave. */
export function StepRunsList({ runs }: { runs: StepRunEntry[] }) {
  if (runs.length === 0) {
    return (
      <p className="text-muted-foreground text-sm" data-record="true">
        No runs reached this step yet. Click Try it to run it.
      </p>
    );
  }
  return (
    <ol className="space-y-3">
      {runs.map((run) => {
        const status = RUN_STATUS[run.status] ?? { label: run.status, className: "bg-muted" };
        return (
          <li key={run.runId} className="rounded-lg border p-3">
            <div className="mb-2 flex items-center gap-2 text-xs">
              <Badge variant="outline" data-record="true">
                {run.isTest ? "Test" : "Live"}
              </Badge>
              <span className="text-muted-foreground">{RUN_TIME.format(new Date(run.startedAt))}</span>
              <span className={cn("ml-auto rounded px-1.5 py-0.5", status.className)} data-record="true">
                Run: {status.label}
              </span>
            </div>
            <ul className="space-y-2">
              {run.lines.map((line) => {
                const note = line.note ? OUTCOME_NOTES[line.note] : undefined;
                return (
                  <li key={line.at} className="space-y-1.5 text-sm">
                    <div className="flex items-start gap-2">
                      <OutcomeIcon outcome={line.outcome} className="mt-0.5 h-4 w-4" />
                      {/* Engine text can carry the streamer's own words, so replay masks it. */}
                      <p className="min-w-0 flex-1 break-words">{line.message ?? "Done"}</p>
                    </div>
                    {note && (
                      <div className="bg-muted/50 space-y-1 rounded-md p-2 text-xs" data-record="true">
                        <p className="font-medium">{note.title}</p>
                        {note.body.map((text) => (
                          <p key={text}>{text}</p>
                        ))}
                      </div>
                    )}
                    {line.values.length > 0 && (
                      <dl className="bg-muted/30 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 rounded-md p-2 text-xs">
                        {line.values.map((value) => (
                          <div key={value.label} className="contents">
                            <dt className="text-muted-foreground" data-record="true">
                              {value.label}
                            </dt>
                            <dd className="break-all">{value.value}</dd>
                          </div>
                        ))}
                      </dl>
                    )}
                  </li>
                );
              })}
            </ul>
          </li>
        );
      })}
    </ol>
  );
}
