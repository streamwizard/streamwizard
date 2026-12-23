import { Badge } from "@repo/ui";
import { LocalTime } from "@/components/shared/local-time";
import { CONTENT_STATUS_LABELS } from "@/lib/cms/content-types";
import { reviewBadge, reviewLabel } from "@/lib/cms/review";
import type { ContentRow } from "./content-list-view";
import { ScheduleBadges } from "./schedule-badges";

/** Where a post in the list stands: on the site or not, in review, and what is waiting to go live. */
export function StatusBadges({ row }: { row: ContentRow }) {
  return (
    <span className="flex flex-wrap gap-1">
      <Badge variant={row.status === "published" ? "default" : "secondary"} className="text-xs">
        {CONTENT_STATUS_LABELS[row.status]}
      </Badge>
      {row.planned && (
        <Badge variant="secondary" className="text-xs">
          Update planned
        </Badge>
      )}
      {(row.status === "scheduled" || row.planned) && row.publishAt && (
        <LocalTime iso={row.publishAt} className="text-xs text-muted-foreground" />
      )}
      {row.review.state !== "none" && (
        <Badge variant={reviewBadge(row.review)} className="text-xs">
          {reviewLabel(row.review)}
        </Badge>
      )}
      {row.unpublishedChanges && (
        <Badge variant="outline" className="text-xs">
          Unpublished changes
        </Badge>
      )}
      <ScheduleBadges lateMinutes={row.lateMinutes} error={row.scheduleError} />
    </span>
  );
}
