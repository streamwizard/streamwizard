"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { CircleAlert, Clock } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@repo/ui";
import { dismissScheduleFailureAction } from "@/actions/cms/schedule";
import { useActionTransition } from "@/hooks/use-action-transition";
import { useHydrated } from "@/hooks/use-hydrated";
import { lateText, type ScheduleNotice } from "@/lib/cms/publish/schedule-notice";

const DAY = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", year: "numeric" });
const TIME = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit" });

/** "3 November 2026 at 09:00" in the admin's own timezone, which only the browser knows. */
function missedText(missedAt: string | null, hydrated: boolean): string {
  if (!missedAt || !hydrated) return "This didn't go live at its scheduled time.";
  const date = new Date(missedAt);
  return `This didn't go live on ${DAY.format(date)} at ${TIME.format(date)}.`;
}

interface ScheduleBannerProps {
  contentId: string;
  notice: ScheduleNotice | null;
  /** When to look again how a scheduled post is doing. Null for a post without a schedule. */
  checkMs: number | null;
  onSchedule: () => void;
  onPublish: () => void;
  disabled: boolean;
}

/**
 * Says so when a schedule failed or a scheduled post is late. It also keeps an
 * open editor honest: a post that should be live by now is looked up again,
 * so the page doesn't go on saying "Goes live" with a time in the past.
 */
export function ScheduleBanner({ contentId, notice, checkMs, onSchedule, onPublish, disabled }: ScheduleBannerProps) {
  const router = useRouter();
  const hydrated = useHydrated();
  const [pending, start] = useActionTransition();

  useEffect(() => {
    if (checkMs === null) return;
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") router.refresh();
    }, checkMs);
    return () => clearInterval(timer);
  }, [router, checkMs]);

  if (!notice) return null;

  const dismiss = () =>
    start(async () => {
      const result = await dismissScheduleFailureAction(contentId);
      if (result.error) toast.error(result.error);
    });

  const busy = pending || disabled;
  const failed = notice.kind === "failed";
  const Icon = failed ? CircleAlert : Clock;
  return (
    <div
      role={failed ? "alert" : "status"}
      className="flex flex-wrap items-center gap-3 rounded-lg border border-amber-500/50 bg-amber-500/5 p-3 text-sm"
    >
      <Icon className="size-4 shrink-0 text-amber-600 dark:text-amber-400" aria-hidden />
      <span className="min-w-60 flex-1">
        {failed ? (
          <>
            <strong className="font-medium">{missedText(notice.missedAt, hydrated)}</strong> It&apos;s a draft again.{" "}
            {notice.reason}
          </>
        ) : (
          <>
            <strong className="font-medium">{lateText(notice.minutes)}.</strong>{" "}
            {notice.retrying
              ? "Something went wrong on our side, so we're trying again. You don't have to do anything."
              : "The scheduler hasn't picked it up yet. If it can't wait, publish it now."}
          </>
        )}
      </span>
      <div className="flex flex-wrap items-center gap-2">
        {failed && (
          <Button size="sm" className="h-11 md:h-8" onClick={onSchedule} disabled={busy}>
            Schedule again
          </Button>
        )}
        <Button size="sm" variant="outline" className="h-11 md:h-8" onClick={onPublish} disabled={busy}>
          Publish now
        </Button>
        {failed && (
          <Button size="sm" variant="ghost" className="h-11 md:h-8" onClick={dismiss} disabled={pending}>
            Dismiss
          </Button>
        )}
      </div>
    </div>
  );
}
