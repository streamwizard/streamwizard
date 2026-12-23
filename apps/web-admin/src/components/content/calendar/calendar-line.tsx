import Link from "next/link";
import { Badge } from "@repo/ui";
import { ScheduleBadges } from "@/components/content/schedule-badges";
import { LocalTime } from "@/components/shared/local-time";
import type { CalendarEntry, CalendarKind } from "@/lib/cms/calendar/entries";
import { CONTENT_STATUS_LABELS, CONTENT_TYPE_LABELS } from "@/lib/cms/content-types";

/** What a line means. A failed schedule has its own badge. */
const KINDS: Record<Exclude<CalendarKind, "failed">, { label: string; variant: "default" | "secondary" | "outline" }> = {
  scheduled: { label: CONTENT_STATUS_LABELS.scheduled, variant: "secondary" },
  planned: { label: "Update planned", variant: "secondary" },
  live: { label: "Went live", variant: "default" },
  updated: { label: "Updated", variant: "outline" },
};

/** One post on one day. The whole line opens the editor. */
export function CalendarLine({ entry }: { entry: CalendarEntry }) {
  const kind = entry.kind === "failed" ? null : KINDS[entry.kind];
  return (
    <li className="relative flex gap-3 px-4 py-3 hover:bg-muted/50">
      <LocalTime iso={entry.at} format="clock" className="w-10 shrink-0 text-sm text-muted-foreground tabular-nums" />
      <div className="min-w-0 flex-1 space-y-1.5 lg:flex lg:items-start lg:justify-between lg:gap-3 lg:space-y-0">
        <Link
          href={`/content/${entry.id}`}
          className="block text-sm font-medium break-words after:absolute after:inset-0 focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-ring/50"
        >
          {entry.title.trim() || <em className="text-muted-foreground">Untitled</em>}
        </Link>
        <span className="flex shrink-0 flex-wrap gap-1">
          <Badge variant="outline" className="text-xs">
            {CONTENT_TYPE_LABELS[entry.type].badge}
          </Badge>
          {kind && (
            <Badge variant={kind.variant} className="text-xs">
              {kind.label}
            </Badge>
          )}
          <ScheduleBadges lateMinutes={entry.lateMinutes} error={entry.reason} />
        </span>
      </div>
    </li>
  );
}
