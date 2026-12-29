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
  Label,
} from "@repo/ui";
import { publishContentAction, unarchiveContentAction, unpublishContentAction } from "@/actions/cms/publish";
import { unscheduleContentAction } from "@/actions/cms/schedule";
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
import type { ContentStatus } from "./content-editor";
import { useCheckJump } from "./checks/check-jumps";
import { ScheduleDialog, type ScheduleKind } from "./dialogs/schedule-dialog";
import { useOverview } from "./overview-context";
import { TakeDownCheck } from "./linked-from";
import { ReadinessList } from "./readiness-list";
import { useActionTransition } from "@/hooks/use-action-transition";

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
  /** When a scheduled post, or the planned update of a live one, goes live. */
  publishAt: string | null;
  /** A live post has an update that waits for its time. */
  planned: boolean;
  /** The live post's draft has changes that aren't on the site, and aren't planned either. */
  changes: boolean;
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
 * A scheduled post goes live with whatever is saved at its time, a planned
 * update with the draft as it was when it was planned.
 */
export const PublishControls = memo(function PublishControls(props: PublishControlsProps) {
  const { contentId, status, path, livePath, addressNote, liveUrl, publishAt, planned, move, disabled } = props;
  const { readiness, setPublishing } = useOverview();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [minorEdit, setMinorEdit] = useState(false);
  const [takeDown, setTakeDown] = useState<"draft" | "archived" | null>(null);
  const [scheduling, setScheduling] = useState<ScheduleKind | null>(null);
  const [pending, start] = useActionTransition();
  const live = status === "published";
  const errors = readiness.filter((item) => item.severity === "error");
  const warnings = readiness.filter((item) => item.severity === "warning");

  const scheduled = status === "scheduled";

  // Before the dialog is on screen, so it never says a post is ready that no longer is.
  const asking = open || scheduling !== null;
  useLayoutEffect(() => setPublishing(asking), [asking, setPublishing]);

  // The dialog holds on to the focus until it is gone, so the jump to a check waits for that.
  const jump = useCheckJump();
  const jumpTo = useRef<ReadinessItem | null>(null);
  const closeAndJump = (item: ReadinessItem) => {
    jumpTo.current = item;
    setOpen(false);
    setScheduling(null);
  };
  const onClosed = (event: Event) => {
    const item = jumpTo.current;
    jumpTo.current = null;
    if (!item) return;
    // The focus goes with the jump, not back to where it was.
    event.preventDefault();
    jump(item);
  };

  /** "Small fix" is about one update, so it starts unticked. */
  const ask = () => {
    setMinorEdit(false);
    setOpen(true);
  };

  const done = (message: string) => {
    toast.success(message);
    setOpen(false);
    setScheduling(null);
    router.refresh();
  };

  const schedule = () => setScheduling(live ? "update" : "first");
  const changeTime = () => setScheduling(live ? "move" : "first");

  const unschedule = () =>
    start(async () => {
      const result = await move((lockVersion) => unscheduleContentAction(contentId, lockVersion));
      if (!result) return void toast.error("Couldn't save your last changes. Try again?");
      if (result.error) return void toast.error(result.error);
      done(live ? "Planned update cancelled. The page stays as it is." : "Schedule cancelled. It's a draft again.");
    });

  usePublishDialogs(props.dialogs, { publish: ask, schedule, changeTime, unschedule });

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
        <Button className="h-11 rounded-r-none md:h-9" onClick={ask} disabled={busy}>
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
              <DropdownMenuItem onSelect={schedule}>
                <CalendarClock aria-hidden />
                Schedule…
              </DropdownMenuItem>
            )}
            {props.changes && (
              <DropdownMenuItem onSelect={schedule}>
                <CalendarClock aria-hidden />
                {planned ? "Schedule the newest version…" : "Schedule update…"}
              </DropdownMenuItem>
            )}
            {(scheduled || planned) && (
              <>
                <DropdownMenuItem onSelect={changeTime}>
                  <CalendarClock aria-hidden />
                  Change the time…
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={unschedule}>
                  <CalendarX aria-hidden />
                  {planned ? "Cancel the planned update" : "Cancel the schedule"}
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
              {planned && <p>The update you planned is cancelled, because this replaces it.</p>}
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

      <ScheduleDialog
        contentId={contentId}
        kind={scheduling}
        onClose={() => setScheduling(null)}
        onCloseAutoFocus={onClosed}
        path={path}
        addressNote={addressNote}
        publishAt={publishAt}
        errors={errors}
        onJump={closeAndJump}
        move={move}
        onDone={done}
      />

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
              {planned && " The update you planned is cancelled. Its version stays in the revisions."}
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
