import { Badge } from "@repo/ui";
import { lateText } from "@/lib/cms/publish/schedule-notice";

/** For the posts list: a scheduled post whose time has passed, or a schedule that failed. */
export function ScheduleBadges({ lateMinutes, error }: { lateMinutes: number | null; error: string | null }) {
  if (lateMinutes !== null) {
    return (
      <Badge variant="destructive" className="text-xs">
        {lateText(lateMinutes)}
      </Badge>
    );
  }
  if (!error) return null;
  return (
    <Badge variant="destructive" className="text-xs" title={error}>
      Schedule failed
    </Badge>
  );
}
