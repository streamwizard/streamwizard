import { StepIcon } from "@/components/shared/workflows/step-icon";

/** Where a workflow starts, with its icon. */
export function StartLabel({ icon, type }: { icon: string; type: string }) {
  return (
    <span className="flex items-center gap-1.5">
      <StepIcon name={icon} className="size-4 shrink-0" />
      {type}
    </span>
  );
}
