import type { ReactNode } from "react";
import { Card } from "@repo/ui/components/ui/card";
import { cn } from "@/lib/utils";

interface PanelProps {
  /** Of the heading, unique on the page. */
  id: string;
  title: string;
  /** Next to the heading: a switch or a button. */
  action?: ReactNode;
  /** How much of the grid it takes. */
  className?: string;
  children: ReactNode;
}

/** One part of the numbers. As high as what is next to it, so a row has no holes. */
export function Panel({ id, title, action, className, children }: PanelProps) {
  return (
    <section aria-labelledby={id} className={cn("@container min-w-0", className)}>
      <Card className="h-full gap-4 p-4 text-sm">
        <div className="flex min-h-8 flex-wrap items-center justify-between gap-x-3 gap-y-2">
          <h3 id={id} className="text-base font-semibold" data-record="true">
            {title}
          </h3>
          {action}
        </div>
        {children}
      </Card>
    </section>
  );
}
