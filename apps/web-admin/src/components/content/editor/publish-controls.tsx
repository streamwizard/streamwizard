"use client";

import { memo, useLayoutEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  Archive,
  CalendarClock,
  CalendarX,
  ChevronDown,
  ExternalLink,
  FileText,
  Rocket,
  Undo2,
} from "lucide-react";
import { toast } from "sonner";
import {
  Button,
  Checkbox,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Input,
  Label,
} from "@repo/ui";
import {
  publishContentAction,
  scheduleContentAction,
  unarchiveContentAction,
  unpublishContentAction,
  unscheduleContentAction,
} from "@/actions/cms/publish";
import { usePublishDialogs, type PublishDialogsRef } from "@/components/content/editor/publish-dialogs";
import {
  ResponsiveDialog,
  ResponsiveDialogContent,
  ResponsiveDialogDescription,
  ResponsiveDialogFooter,
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
} from "@/components/shared/responsive-dialog";
import type { MoveResult } from "@/lib/cms/editor/move";
import type { ReadinessItem } from "@repo/cms/publish/readiness";
import { updateNote } from "@/lib/cms/publish/publish";
import {
  defaultScheduleTime,
  latestScheduleTime,
  readScheduleTime,
  toLocalInputValue,
} from "@/lib/cms/publish/schedule-time";
import { formatLocalTime } from "@/lib/local-time";
import type { ContentStatus } from "./content-editor";
import { useCheckJump } from "./checks/check-jumps";
import { useOverview } from "./draft-overview";
import { TakeDownCheck } from "./linked-from";
import { ReadinessList } from "./readiness-list";
import { useActionTransition } from "@/hooks/use-action-transition";

const TIME_ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone;

interface PublishControlsProps {
  dialogs: PublishDialogsRef;
  contentId: string;
  status: ContentStatus;
  /** "/blog/slug" as it will be once published, for the confirm dialog. */
  path: string;
  /** Where the live page is now: not `path` while the draft has a new slug. */
  livePath: string | null;
  /** What publishing at `path` does to the post that used to live there. */
  addressNote: string | null;
  /** The live page, when the post is on the site and the site URL is known. */
  liveUrl: string | null;
  /** When a scheduled post goes live. */
  publishAt: string | null;
  /**
   * Saves pending edits, then runs the action with the lock version that save
   * left. Null when saving failed, and then the action didn't run.
   */
  move: (action: (lockVersion: number) => Promise<MoveResult>) => Promise<MoveResult | null>;
  disabled: boolean;
}

/**
 * Publish, Schedule, Update, Unpublish, Archive. Publishing always saves first
 * and then puts the saved draft live, so what the admin sees is what goes out.
 * A scheduled post goes live with whatever is saved at its time.
 */
export const PublishControls = memo(function PublishControls(props: PublishControlsProps) {
  const { contentId, status, path, livePath, addressNote, liveUrl, publishAt, move, disabled } = props;
  const { readiness, setPublishing } = useOverview();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [minorEdit, setMinorEdit] = useState(false);
  const [takeDown, setTakeDown] = useState<"draft" | "archived" | null>(null);
  const [scheduleOpen, setScheduleOpen] = useState(false);
  const [when, setWhen] = useState("");
  const [pending, start] = useActionTransition();
  const live = status === "published";
  const errors = readiness.filter((item) => item.severity === "error");
  const warnings = readiness.filter((item) => item.severity === "warning");

  const scheduled = status === "scheduled";
  const now = new Date();
  const reading = readScheduleTime(when, now, publishAt ? new Date(publishAt) : null);

  // Before the dialog is on screen, so it never says a post is ready that no longer is.
  const asking = open || scheduleOpen;
  useLayoutEffect(() => setPublishing(asking), [asking, setPublishing]);

  // The dialog holds on to the focus until it is gone, so the jump to a check waits for that.
  const jump = useCheckJump();
  const jumpTo = useRef<ReadinessItem | null>(null);
  const closeAndJump = (item: ReadinessItem) => {
    jumpTo.current = item;
    setOpen(false);
    setScheduleOpen(false);
  };
  const onClosed = (event: Event) => {
    const item = jumpTo.current;
    jumpTo.current = null;
    if (!item) return;
    // The focus goes with the jump, not back to where it was.
    event.preventDefault();
    jump(item);
  };

  const done = (message: string) => {
    toast.success(message);
    setOpen(false);
    setScheduleOpen(false);
    router.refresh();
  };

  const openSchedule = () => {
    setWhen(toLocalInputValue(publishAt ? new Date(publishAt) : defaultScheduleTime(new Date())));
    setScheduleOpen(true);
  };

  usePublishDialogs(props.dialogs, { publish: () => setOpen(true), schedule: openSchedule });

  const schedule = () =>
    start(async () => {
      const { moment } = reading;
      if (!moment) return void toast.error("Pick a date and time.");
      const result = await move((lockVersion) => scheduleContentAction(contentId, lockVersion, moment.toISOString()));
      if (!result) return void toast.error("Couldn't save your last changes, so nothing was scheduled.");
      if (result.error) return void toast.error(result.error);
      done(`Scheduled for ${formatLocalTime(moment, "weekday")}.`);
    });

  const unschedule = () =>
    start(async () => {
      const result = await move((lockVersion) => unscheduleContentAction(contentId, lockVersion));
      if (!result) return void toast.error("Couldn't save your last changes. Try again?");
      if (result.error) return void toast.error(result.error);
      done("Schedule cancelled. It's a draft again.");
    });

  const publish = () =>
    start(async () => {
      const result = await move((lockVersion) => publishContentAction(contentId, lockVersion, live && minorEdit));
      if (!result) return void toast.error("Couldn't save your last changes, so nothing was published.");
      if (result.error) return void toast.error(result.error);
      done(live ? "Updated on the site." : "Published. It's live.");
    });

  const unpublish = (to: "draft" | "archived") =>
    start(async () => {
      const result = await move((lockVersion) => unpublishContentAction(contentId, lockVersion, to));
      if (!result) return void toast.error("Couldn't save your last changes. Try again?");
      if (result.error) return void toast.error(result.error);
      setTakeDown(null);
      done(to === "draft" ? "Taken off the site. It's a draft again." : "Archived and taken off the site.");
    });

  const unarchive = () =>
    start(async () => {
      const result = await move((lockVersion) => unarchiveContentAction(contentId, lockVersion));
      if (!result) return void toast.error("Couldn't save your last changes. Try again?");
      if (result.error) return void toast.error(result.error);
      done("Back in drafts.");
    });

  const busy = pending || disabled;

  return (
    <>
      {liveUrl && (
        <Button variant="ghost" className="h-11 md:h-9" asChild>
          <a href={liveUrl} target="_blank" rel="noopener noreferrer">
            <ExternalLink aria-hidden />
            View on site
          </a>
        </Button>
      )}

      <div className="flex">
        <Button className="h-11 rounded-r-none md:h-9" onClick={() => setOpen(true)} disabled={busy}>
          <Rocket aria-hidden />
          {live ? "Update" : status === "archived" ? "Publish again" : scheduled ? "Publish now" : "Publish"}
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              className="h-11 rounded-l-none border-l border-primary-foreground/20 px-2 md:h-9"
              disabled={busy}
              aria-label="More publishing options"
            >
              <ChevronDown />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {status === "draft" && (
              <DropdownMenuItem onSelect={openSchedule}>
                <CalendarClock aria-hidden />
                Schedule…
              </DropdownMenuItem>
            )}
            {scheduled && (
              <>
                <DropdownMenuItem onSelect={openSchedule}>
                  <CalendarClock aria-hidden />
                  Change the time…
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={unschedule}>
                  <CalendarX aria-hidden />
                  Cancel the schedule
                </DropdownMenuItem>
              </>
            )}
            {live && (
              <>
                <DropdownMenuItem onSelect={() => setTakeDown("draft")}>
                  <FileText aria-hidden />
                  Unpublish (back to draft)
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => setTakeDown("archived")}>
                  <Archive aria-hidden />
                  Archive
                </DropdownMenuItem>
              </>
            )}
            {status === "archived" && (
              <DropdownMenuItem onSelect={unarchive}>
                <Undo2 aria-hidden />
                Back to drafts
              </DropdownMenuItem>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      <ResponsiveDialog open={open} onOpenChange={setOpen}>
        <ResponsiveDialogContent onCloseAutoFocus={onClosed}>
          <ResponsiveDialogHeader>
            <ResponsiveDialogTitle>
              {errors.length > 0 ? "Not ready yet" : live ? "Update the live page?" : "Publish it?"}
            </ResponsiveDialogTitle>
            <ResponsiveDialogDescription>
              {errors.length > 0
                ? "Fix these first. They're also on the Checks tab."
                : live
                  ? updateNote(path, livePath)
                  : scheduled
                    ? `It goes live at ${path} right away instead of at its scheduled time.`
                    : `It goes live at ${path} right away.`}
            </ResponsiveDialogDescription>
          </ResponsiveDialogHeader>

          {errors.length > 0 ? (
            <ReadinessList items={errors} onJump={closeAndJump} />
          ) : (
            <div className="space-y-4 text-sm">
              {addressNote && <p className="text-amber-600 dark:text-amber-400">{addressNote}</p>}
              {warnings.length > 0 && (
                <p className="text-muted-foreground">
                  {warnings.length === 1 ? "1 thing is" : `${warnings.length} things are`} still worth a look on the
                  Checks tab. They don&apos;t block publishing.
                </p>
              )}
              {live && (
                <div className="flex items-start gap-2">
                  <Checkbox
                    id={`${contentId}-minor`}
                    checked={minorEdit}
                    onCheckedChange={(value) => setMinorEdit(value === true)}
                    className="mt-0.5"
                  />
                  <Label htmlFor={`${contentId}-minor`} className="grid gap-1 font-normal leading-snug">
                    <span>Small fix</span>
                    <span className="text-muted-foreground">
                      Typos and the like. Keeps the &quot;Updated&quot; date readers see.
                    </span>
                  </Label>
                </div>
              )}
            </div>
          )}

          <ResponsiveDialogFooter>
            <Button variant="ghost" onClick={() => setOpen(false)}>
              {errors.length > 0 ? "Close" : "Cancel"}
            </Button>
            {errors.length === 0 && (
              <Button onClick={publish} disabled={pending}>
                {live ? "Update" : "Publish"}
              </Button>
            )}
          </ResponsiveDialogFooter>
        </ResponsiveDialogContent>
      </ResponsiveDialog>

      <ResponsiveDialog open={scheduleOpen} onOpenChange={setScheduleOpen}>
        <ResponsiveDialogContent onCloseAutoFocus={onClosed}>
          <ResponsiveDialogHeader>
            <ResponsiveDialogTitle>{errors.length > 0 ? "Not ready yet" : "Schedule it"}</ResponsiveDialogTitle>
            <ResponsiveDialogDescription>
              {errors.length > 0
                ? "Fix these first. A post has to pass the checks to be scheduled."
                : `It goes live at ${path} at this time, with whatever is saved by then.`}
            </ResponsiveDialogDescription>
          </ResponsiveDialogHeader>
          {errors.length > 0 ? (
            <ReadinessList items={errors} onJump={closeAndJump} />
          ) : (
            <div className="space-y-2">
              {addressNote && <p className="text-sm text-amber-600 dark:text-amber-400">{addressNote}</p>}
              <Label htmlFor={`${contentId}-publish-at`}>Goes live</Label>
              <Input
                id={`${contentId}-publish-at`}
                type="datetime-local"
                value={when}
                min={toLocalInputValue(now)}
                max={toLocalInputValue(latestScheduleTime(now))}
                aria-invalid={reading.error !== null}
                aria-describedby={`${contentId}-publish-at-note`}
                onChange={(event) => setWhen(event.target.value)}
                className="h-11 md:h-9"
              />
              <p id={`${contentId}-publish-at-note`} className="text-xs text-muted-foreground" aria-live="polite">
                {reading.error ? <span className="text-destructive">{reading.error}</span> : `Your time (${TIME_ZONE}).`}
              </p>
            </div>
          )}
          <ResponsiveDialogFooter>
            <Button variant="ghost" onClick={() => setScheduleOpen(false)}>
              {errors.length > 0 ? "Close" : "Cancel"}
            </Button>
            {errors.length === 0 && (
              <Button onClick={schedule} disabled={pending || !reading.moment}>
                Schedule
              </Button>
            )}
          </ResponsiveDialogFooter>
        </ResponsiveDialogContent>
      </ResponsiveDialog>

      <ResponsiveDialog open={takeDown !== null} onOpenChange={(value) => !value && setTakeDown(null)}>
        <ResponsiveDialogContent>
          <ResponsiveDialogHeader>
            <ResponsiveDialogTitle>
              {takeDown === "archived" ? "Archive it?" : "Take it off the site?"}
            </ResponsiveDialogTitle>
            <ResponsiveDialogDescription>
              {livePath ?? path} stops working right away and drops out of the lists and the sitemap.
              {takeDown === "archived"
                ? " It stays in the archive until you publish it again."
                : " It becomes a draft you can keep editing."}
            </ResponsiveDialogDescription>
          </ResponsiveDialogHeader>
          <TakeDownCheck contentId={contentId}>
            {({ checking, breaks }) => (
              <ResponsiveDialogFooter>
                <Button variant="ghost" onClick={() => setTakeDown(null)}>
                  Cancel
                </Button>
                <Button
                  variant="destructive"
                  onClick={() => takeDown && unpublish(takeDown)}
                  disabled={pending || checking}
                >
                  {breaks ? "Take it down anyway" : takeDown === "archived" ? "Archive" : "Unpublish"}
                </Button>
              </ResponsiveDialogFooter>
            )}
          </TakeDownCheck>
        </ResponsiveDialogContent>
      </ResponsiveDialog>
    </>
  );
});
