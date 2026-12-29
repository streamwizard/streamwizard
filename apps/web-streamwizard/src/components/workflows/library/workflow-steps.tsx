import { StepOutline } from "@repo/ui/components/step-outline";
import type { OutlineStep } from "@repo/workflows/library/outline";
import { StepIcon } from "@/components/shared/workflows/step-icon";

/** Every step of a shared workflow, as the maker, the library and the public site show it. */
export function WorkflowSteps({ steps }: { steps: OutlineStep[] }) {
  return <StepOutline steps={steps} renderIcon={(name) => <StepIcon name={name} className="size-4" />} />;
}
