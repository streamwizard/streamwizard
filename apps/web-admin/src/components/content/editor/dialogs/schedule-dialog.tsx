"use client";

import { useState } from "react";
import { toast } from "sonner";
import { Button, Input, Label } from "@repo/ui";
import type { ReadinessItem } from "@repo/cms/publish/readiness";
import { movePlannedUpdateAction, scheduleContentAction } from "@/actions/cms/schedule";
import {
  ResponsiveDialog,
  ResponsiveDialogContent,
  ResponsiveDialogDescription,
  ResponsiveDialogFooter,
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
} from "@/components/shared/responsive-dialog";
import { useActionTransition } from "@/hooks/use-action-transition";
import type { MoveResult } from "@/lib/cms/editor/move";
import {
  defaultScheduleTime,
  latestScheduleTime,
  readScheduleTime,
  toLocalInputValue,
} from "@/lib/cms/publish/schedule-time";
import { formatLocalTime } from "@/lib/local-time";
import { ReadinessList } from "../readiness-list";

const TIME_ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone;

/** first: a post that isn't live yet. update: the draft of a live post. move: another time for the update that is planned. */
export type ScheduleKind = "first" | "update" | "move";

interface ScheduleDialogProps {
  contentId: string;
  /** What it is open for. Null while it's closed. */
  kind: ScheduleKind | null;
  onClose: () => void;
  onCloseAutoFocus: (event: Event) => void;
  path: string;
  addressNote: string | null;
  /** When the post, or its planned update, goes live now. */
  publishAt: string | null;
  /** What keeps the draft from going live. A planned version was checked already. */
  errors: ReadinessItem[];
  onJump: (item: ReadinessItem) => void;
  move: (action: (lockVersion: number) => Promise<MoveResult>) => Promise<MoveResult | null>;
  onDone: (message: string) => void;
}

const TITLES: Record<ScheduleKind, string> = {
  first: "Schedule it",
  update: "Schedule this update",
  move: "Change the time",
};

function explain(kind: ScheduleKind, path: string, replaces: boolean): string {
  if (kind === "first") return `It goes live at ${path} at this time, with whatever is saved by then.`;
  if (kind === "move")
    return "The version you planned goes live at this time instead. Later changes to the draft still aren't in it.";
  return `Your draft as it is now goes live at ${path} at this time. Until then the page stays as it is. What you change after this isn't in it.${
    replaces ? " This replaces the update you planned before." : ""
  }`;
}

/** Picks when a post goes live, in the admin's own time zone. */
export function ScheduleDialog({ kind, onClose, onCloseAutoFocus, ...props }: ScheduleDialogProps) {
  // The text stays while the dialog fades out.
  const [shown, setShown] = useState<ScheduleKind>(kind ?? "first");
  if (kind && kind !== shown) setShown(kind);
  return (
    <ResponsiveDialog open={kind !== null} onOpenChange={(open) => !open && onClose()}>
      <ResponsiveDialogContent onCloseAutoFocus={onCloseAutoFocus}>
        <ScheduleForm {...props} kind={shown} onClose={onClose} />
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  );
}

/** Mounts with the dialog, so it opens on the time that counts then. */
function ScheduleForm(props: Omit<ScheduleDialogProps, "kind" | "onCloseAutoFocus"> & { kind: ScheduleKind }) {
  const { contentId, kind, publishAt, path } = props;
  const [current] = useState(() => (publishAt ? new Date(publishAt) : null));
  const [when, setWhen] = useState(() => toLocalInputValue(current ?? defaultScheduleTime(new Date())));
  const [pending, start] = useActionTransition();
  const now = new Date();
  const reading = readScheduleTime(when, now, current);
  const errors = kind === "move" ? [] : props.errors;
  const id = `${contentId}-publish-at`;

  const schedule = () =>
    start(async () => {
      const { moment } = reading;
      if (!moment) return void toast.error("Pick a date and time.");
      const action = kind === "move" ? movePlannedUpdateAction : scheduleContentAction;
      const result = await props.move((lockVersion) => action(contentId, lockVersion, moment.toISOString()));
      if (!result) return void toast.error("Couldn't save your last changes, so nothing was scheduled.");
      if (result.error) return void toast.error(result.error);
      props.onDone(`${kind === "first" ? "Scheduled" : "Update planned"} for ${formatLocalTime(moment, "weekday")}.`);
    });

  return (
    <>
      <ResponsiveDialogHeader>
        <ResponsiveDialogTitle>{errors.length > 0 ? "Not ready yet" : TITLES[kind]}</ResponsiveDialogTitle>
        <ResponsiveDialogDescription>
          {errors.length > 0
            ? "Fix these first. A post has to pass the checks to be scheduled."
            : explain(kind, path, current !== null)}
        </ResponsiveDialogDescription>
      </ResponsiveDialogHeader>
      {errors.length > 0 ? (
        <ReadinessList items={errors} onJump={props.onJump} />
      ) : (
        <div className="space-y-2">
          {kind !== "move" && props.addressNote && (
            <p className="text-sm text-amber-600 dark:text-amber-400">{props.addressNote}</p>
          )}
          <Label htmlFor={id}>Goes live</Label>
          <Input
            id={id}
            type="datetime-local"
            value={when}
            min={toLocalInputValue(now)}
            max={toLocalInputValue(latestScheduleTime(now))}
            aria-invalid={reading.error !== null}
            aria-describedby={`${id}-note`}
            onChange={(event) => setWhen(event.target.value)}
            className="h-11 md:h-9"
          />
          <p id={`${id}-note`} className="text-xs text-muted-foreground" aria-live="polite">
            {reading.error ? <span className="text-destructive">{reading.error}</span> : `Your time (${TIME_ZONE}).`}
          </p>
        </div>
      )}
      <ResponsiveDialogFooter>
        <Button variant="ghost" onClick={props.onClose}>
          {errors.length > 0 ? "Close" : "Cancel"}
        </Button>
        {errors.length === 0 && (
          <Button onClick={schedule} disabled={pending || !reading.moment}>
            {kind === "move" ? "Change time" : "Schedule"}
          </Button>
        )}
      </ResponsiveDialogFooter>
    </>
  );
}
