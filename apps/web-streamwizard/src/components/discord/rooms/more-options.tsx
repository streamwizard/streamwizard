import type { ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@repo/ui";

/** Settings that are fine as they are, one press away. */
export function MoreOptions({ open = false, children }: { open?: boolean; children: ReactNode }) {
  return (
    <Collapsible defaultOpen={open}>
      <CollapsibleTrigger className="group text-muted-foreground hover:text-foreground focus-visible:ring-ring/50 flex min-h-11 items-center gap-1 rounded text-sm outline-none focus-visible:ring-[3px] md:min-h-8">
        <ChevronDown aria-hidden className="h-4 w-4 transition-transform group-data-[state=closed]:-rotate-90 motion-reduce:transition-none" /> More options
      </CollapsibleTrigger>
      <CollapsibleContent className="mt-3 space-y-5">{children}</CollapsibleContent>
    </Collapsible>
  );
}
