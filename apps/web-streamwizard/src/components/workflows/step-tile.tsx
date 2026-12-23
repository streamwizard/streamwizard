import { StepIcon } from "./step-icon";

/** A workflow's icon in the lists it is picked from. Not in the primary color: in light mode that is nearly white. */
export function StepTile({ name }: { name: string }) {
  return (
    <div className="bg-foreground/10 text-foreground flex size-10 shrink-0 items-center justify-center rounded-lg">
      <StepIcon name={name} className="size-5" />
    </div>
  );
}
