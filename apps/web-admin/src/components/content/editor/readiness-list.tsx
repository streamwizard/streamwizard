import { AlertTriangle, CircleAlert } from "lucide-react";
import { itemSection, type ReadinessItem } from "@repo/cms/publish/readiness";
import { cn } from "@/lib/utils";
import { UpdateLinkButton } from "./update-link-button";
import { HeaderRowButton } from "./header-row-button";

/** What the publish checks found, each with the guide section it is about. A click goes to the place itself. */
export function ReadinessList({ items, onJump }: { items: ReadinessItem[]; onJump: (item: ReadinessItem) => void }) {
  return (
    <ul className="space-y-1.5 text-sm">
      {items.map((item, index) => {
        const { code, message, place, update } = item;
        const warning = item.severity === "warning";
        const Icon = warning ? AlertTriangle : CircleAlert;
        const section = itemSection(item);
        const text = (
          <>
            {section !== undefined && <span className="text-muted-foreground">Section {section + 1}: </span>}
            {message}
          </>
        );
        return (
          <li key={index} className={cn("flex gap-2", warning && "text-muted-foreground")}>
            <Icon
              className={cn(
                "mt-0.5 size-4 shrink-0",
                warning ? "text-amber-500" : "text-destructive",
                place && "max-md:mt-3.5",
              )}
              aria-hidden
            />
            <div className="min-w-0 flex-1">
              {place ? (
                <button
                  type="button"
                  data-check-jump
                  onClick={() => onJump(item)}
                  className="rounded-sm text-left underline decoration-muted-foreground/40 underline-offset-4 hover:text-foreground hover:decoration-current focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring max-md:min-h-11"
                >
                  {text}
                </button>
              ) : (
                text
              )}
              {update && <UpdateLinkButton {...update} />}
              {code === "table_without_header" && place?.kind === "block" && <HeaderRowButton place={place} />}
            </div>
          </li>
        );
      })}
    </ul>
  );
}
