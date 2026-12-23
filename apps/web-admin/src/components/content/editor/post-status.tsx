import { Badge } from "@repo/ui";
import { LocalTime } from "@/components/shared/local-time";
import type { ContentStatus } from "./content-editor";

const STATUS_LABELS: Record<ContentStatus, string> = {
  draft: "Draft",
  scheduled: "Scheduled",
  published: "Published",
  archived: "Archived",
};

/** Where the post stands. `goesLiveAt`: when a scheduled post does, while it is on time. */
export function PostStatus({ status, goesLiveAt }: { status: ContentStatus; goesLiveAt: string | null }) {
  return (
    <>
      <Badge variant={status === "published" ? "default" : "outline"}>{STATUS_LABELS[status]}</Badge>
      {goesLiveAt && (
        <span className="text-xs">
          Goes live <LocalTime iso={goesLiveAt} format="weekday" />
        </span>
      )}
    </>
  );
}
