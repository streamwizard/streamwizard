"use client";

import type { ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@repo/ui";

/** A question that opens its answer below it. */
export function Disclosure({ question, children }: { question: string; children: ReactNode }) {
  return (
    <Collapsible>
      <CollapsibleTrigger className="text-muted-foreground hover:text-foreground focus-visible:ring-ring/50 group flex min-h-11 items-center gap-1 rounded-sm text-sm underline-offset-4 outline-none hover:underline focus-visible:ring-[3px] md:min-h-8">
        {question}
        <ChevronDown
          className="size-4 transition-transform group-data-[state=open]:rotate-180 motion-reduce:transition-none"
          aria-hidden
        />
      </CollapsibleTrigger>
      <CollapsibleContent className="text-muted-foreground mt-1 text-sm">{children}</CollapsibleContent>
    </Collapsible>
  );
}
