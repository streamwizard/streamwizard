import { AlertTriangle, CircleAlert } from "lucide-react";
import type { ReadinessItem } from "@/lib/cms/publish/readiness";
import { cn } from "@/lib/utils";
import { UpdateLinkButton } from "./update-link-button";
import { HeaderRowButton } from "./header-row-button";

/** What the publish checks found, each with the guide section it is about. */
export function ReadinessList({ items }: { items: ReadinessItem[] }) {
  return (
    <ul className="space-y-1.5 text-sm">
      {items.map((item, index) => {
        const warning = item.severity === "warning";
        const Icon = warning ? AlertTriangle : CircleAlert;
        return (
          <li key={index} className={cn("flex gap-2", warning && "text-muted-foreground")}>
            <Icon
              className={cn("mt-0.5 size-4 shrink-0", warning ? "text-amber-500" : "text-destructive")}
              aria-hidden
            />
            <span>
              {item.section !== undefined && (
                <span className="text-muted-foreground">Section {item.section + 1}: </span>
              )}
              {item.message}
              {item.update && <UpdateLinkButton {...item.update} />}
              {item.headerlessTable && <HeaderRowButton section={item.section} path={item.headerlessTable} />}
            </span>
          </li>
        );
      })}
    </ul>
  );
}
