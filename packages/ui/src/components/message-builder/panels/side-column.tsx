"use client";

import { PanelTop } from "lucide-react";
import { cn } from "../../../lib/utils";
import { Button } from "../../ui/button";

interface SideColumnProps {
  /** Its size says whether there is room for the column. */
  ref: React.Ref<HTMLDivElement>;
  /** The panel of the part that is picked. */
  panel: React.ReactNode;
  /** Adds a banner on top of the message, for one without. Undefined when it has one, or can't get one. */
  onAddBanner: (() => void) | undefined;
  /** Keeps its place without being seen, so that nothing moves. */
  hidden: boolean;
}

/** The column next to the message, where the builder has room for one: the settings of the part somebody clicked. */
export function SideColumn({ ref, panel, onAddBanner, hidden }: SideColumnProps) {
  return (
    <div ref={ref} className="hidden border-l pl-5 @4xl/builder:block">
      <div
        className={cn(
          // The bottom leaves room for the bar with the save button.
          "sticky top-4 max-h-[calc(100dvh-7rem)] space-y-4 overflow-y-auto pb-1 pr-1 [scrollbar-width:thin]",
          hidden && "invisible",
        )}
      >
        {panel}
        {onAddBanner && (
          <div className={cn("space-y-2", panel && "border-t pt-4")}>
            <p className="text-sm text-muted-foreground">There is no banner in this message.</p>
            <Button variant="outline" size="sm" onClick={onAddBanner}>
              <PanelTop /> Add a banner
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}
