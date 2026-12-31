import { StepIcon } from "@/components/shared/workflows/step-icon";
import { cn } from "@/lib/utils";

/*
 * What a workflow looks like: the ready-made "Celebrate big cheers", with both
 * ways it can go. A drawing of the canvas, so it has no controls.
 */

function Node({ icon, kind, label, className }: { icon: string; kind: string; label: string; className?: string }) {
  return (
    <div className={cn("flex w-full max-w-64 items-center gap-2 rounded-xl border border-white/[0.12] bg-card p-2 sm:gap-3 sm:p-3", className)}>
      <span className="hidden size-7 shrink-0 items-center justify-center rounded-lg bg-white/[0.07] min-[380px]:flex sm:size-9">
        <StepIcon name={icon} className="size-4" />
      </span>
      <span className="min-w-0">
        <span className="block text-xs text-muted-foreground">{kind}</span>
        <span className="block text-sm font-medium">{label}</span>
      </span>
    </div>
  );
}

const Wire = ({ className }: { className?: string }) => <span aria-hidden="true" className={cn("h-6 w-px bg-white/20", className)} />;

export function WorkflowSketch() {
  return (
    <div className="rounded-2xl border border-white/[0.08] bg-[radial-gradient(rgba(255,255,255,0.09)_1px,transparent_1px)] [background-size:18px_18px] p-5 sm:p-8">
      <div className="flex flex-col items-center">
        <Node icon="gem" kind="When this happens" label="Someone cheers bits" className="border-purple-400/40" />
        <Wire />
        <Node icon="split" kind="Only if" label="Bits is 500 or more" />
      </div>
      <div className="grid grid-cols-2 gap-3 sm:gap-6">
        <div className="flex flex-col items-center">
          <Wire className="h-4" />
          <p className="text-xs font-medium text-emerald-300">Yes</p>
          <Wire className="h-4" />
          <Node icon="megaphone" kind="Do this" label="Send announcement" />
          <Wire />
          <Node icon="image" kind="Then this" label="Show text in my overlay" />
        </div>
        <div className="flex flex-col items-center">
          <Wire className="h-4" />
          <p className="text-xs font-medium text-muted-foreground">No</p>
          <Wire className="h-4" />
          <Node icon="circle-stop" kind="Do this" label="End" />
        </div>
      </div>
    </div>
  );
}
