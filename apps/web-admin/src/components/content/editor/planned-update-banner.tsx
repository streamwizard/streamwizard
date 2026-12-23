import Link from "next/link";
import { CalendarClock, Clock } from "lucide-react";
import { Button } from "@repo/ui";
import { LocalTime } from "@/components/shared/local-time";
import type { PlannedUpdate } from "@/lib/cms/publish/planned-update";
import { lateText, type ScheduleNotice } from "@/lib/cms/publish/schedule-notice";
import { PLANNED_VERSION } from "@/lib/cms/revisions/revision-kinds";
import type { PublishDialogsRef } from "./publish-dialogs";

interface PlannedUpdateBannerProps {
  contentId: string;
  planned: PlannedUpdate;
  /** The draft was changed after the update was planned. */
  laterChanges: boolean;
  /** Set when its time has passed. */
  late: Extract<ScheduleNotice, { kind: "late" }> | null;
  dialogs: PublishDialogsRef;
  disabled: boolean;
}

/** An update to this live post waits for its time: when it goes live, what isn't in it, and how to change that. */
export function PlannedUpdateBanner({
  contentId,
  planned,
  laterChanges,
  late,
  dialogs,
  disabled,
}: PlannedUpdateBannerProps) {
  const Icon = late ? Clock : CalendarClock;
  return (
    <div role="status" className="flex flex-wrap items-center gap-3 rounded-lg border bg-muted/40 p-3 text-sm">
      <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
      <span className="min-w-60 flex-1">
        {late ? (
          <>
            <strong className="font-medium">{lateText(late.minutes, "The planned update should")}.</strong>{" "}
            {late.retrying
              ? "Something went wrong on our side, so we're trying again. You don't have to do anything."
              : "The scheduler hasn't picked it up yet."}
          </>
        ) : (
          <>
            <strong className="font-medium">
              An update goes live <LocalTime iso={planned.publishAt} format="weekday" />.
            </strong>{" "}
            The page stays as it is until then.
          </>
        )}{" "}
        {laterChanges && "What you changed after planning it isn't in there."}
      </span>
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="outline" className="h-11 md:h-8" asChild>
          <Link href={`/content/${contentId}/revisions/${PLANNED_VERSION}`}>See the update</Link>
        </Button>
        {laterChanges && (
          <Button
            size="sm"
            variant="outline"
            className="h-11 md:h-8"
            onClick={() => dialogs.current?.schedule()}
            disabled={disabled}
          >
            Schedule the newest version
          </Button>
        )}
        <Button
          size="sm"
          variant="outline"
          className="h-11 md:h-8"
          onClick={() => dialogs.current?.changeTime()}
          disabled={disabled}
        >
          Change the time
        </Button>
        <Button
          size="sm"
          variant="ghost"
          className="h-11 md:h-8"
          onClick={() => dialogs.current?.unschedule()}
          disabled={disabled}
        >
          Cancel the update
        </Button>
      </div>
    </div>
  );
}
