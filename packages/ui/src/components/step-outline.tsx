import type { ReactNode } from "react";
import { cn } from "../lib/utils";

/** One step of something that runs from top to bottom, with its settings as plain text. */
export type StepOutlineItem = {
  id: string;
  icon: string;
  label: string;
  /** A name someone gave it, shown above the label. */
  name: string | null;
  isTrigger: boolean;
  settings: { label: string; value: string }[];
  /** Settings whoever uses it fills in. */
  toFillIn: string[];
  /** The ways on when it splits. */
  branches: { label: string; steps: StepOutlineItem[] }[];
};

interface StepOutlineProps {
  steps: readonly StepOutlineItem[];
  /** Draws a step's icon; without it the steps show no icon. */
  renderIcon?: (name: string) => ReactNode;
  className?: string;
}

/** A read-only list of steps with everything set in them, branches indented under the step that splits. */
export function StepOutline({ steps, renderIcon, className }: StepOutlineProps) {
  return (
    <ol className={cn("space-y-3", className)}>
      {steps.map((step) => (
        <li key={step.id} className="space-y-3">
          <div className="flex gap-3 rounded-lg border p-3">
            {renderIcon && <div className="bg-muted flex size-8 shrink-0 items-center justify-center rounded-md">{renderIcon(step.icon)}</div>}
            <div className="min-w-0 flex-1 space-y-1.5">
              <p className="font-medium [overflow-wrap:anywhere]">{step.name ?? step.label}</p>
              {(step.isTrigger || step.name) && (
                <p className="text-muted-foreground text-xs">{step.isTrigger ? `Starts it${step.name ? `: ${step.label}` : ""}` : step.label}</p>
              )}
              {step.settings.length > 0 && (
                <dl className="space-y-1 text-sm">
                  {step.settings.map((setting) => (
                    <div key={setting.label} className="sm:flex sm:gap-2">
                      <dt className="text-muted-foreground sm:w-40 sm:shrink-0">{setting.label}</dt>
                      <dd className="min-w-0 whitespace-pre-line [overflow-wrap:anywhere]">{setting.value}</dd>
                    </div>
                  ))}
                </dl>
              )}
              {step.toFillIn.length > 0 && (
                <p className="text-sm text-amber-700 dark:text-amber-400">Your own to pick: {step.toFillIn.join(", ")}</p>
              )}
            </div>
          </div>
          {step.branches.map((branch) => (
            <div key={branch.label} className="ml-4 space-y-2 border-l pl-4">
              <p className="text-muted-foreground text-sm font-medium">{branch.label}</p>
              {branch.steps.length > 0 ? (
                <StepOutline steps={branch.steps} renderIcon={renderIcon} />
              ) : (
                <p className="text-muted-foreground text-sm">Nothing happens.</p>
              )}
            </div>
          ))}
        </li>
      ))}
    </ol>
  );
}
