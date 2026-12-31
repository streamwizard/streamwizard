import { ChevronDown } from "lucide-react";
import { DemoFrame } from "@/components/public/common/demo-frame";
import { cn } from "@/lib/utils";

/* The history of one workflow, with a run of each kind. Statuses and reasons are the ones the product shows. */

const RUNS = [
  { at: "21:14", what: "Raid by ninetoad", status: "Done", steps: ["Send chat message: done", "Give a shoutout: done", "Play a clip in my overlay: done"] },
  { at: "20:52", what: "Raid by toastcrumb", status: "Failed", steps: ["Send chat message: done", "Give a shoutout: reconnect Twitch, then select Run again with this event"] },
  { at: "20:31", what: "Raid by sandwichlord", status: "Skipped", steps: ["More than 30 runs started in one minute, so this one was left out."] },
] as const;

const COLOR = { Done: "text-emerald-300", Failed: "text-red-300", Skipped: "text-amber-200" } as const;

export function RunHistoryDemo() {
  return (
    <DemoFrame label="History of Thank raiders. Open a run.">
      <div className="divide-y divide-white/[0.08]">
        {RUNS.map(({ at, what, status, steps }) => (
          <details key={at} name="run-history" open={status === "Failed"} className="group">
            <summary className="flex min-h-14 cursor-pointer list-none items-center gap-3 px-4 py-3 text-sm outline-none hover:bg-white/[0.03] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-purple-300/70 [&::-webkit-details-marker]:hidden">
              <span className="text-muted-foreground tabular-nums">{at}</span>
              <span className="min-w-0 flex-1 font-medium">{what}</span>
              <span className={cn("font-medium", COLOR[status])}>{status}</span>
              <ChevronDown className="size-4 text-muted-foreground transition-transform group-open:rotate-180" aria-hidden="true" />
            </summary>
            <ul className="space-y-1.5 px-4 pb-4 text-sm text-muted-foreground sm:pl-[4.25rem]">
              {steps.map((step) => (
                <li key={step}>{step}</li>
              ))}
            </ul>
          </details>
        ))}
      </div>
    </DemoFrame>
  );
}
