import Link from "next/link";
import { CircleAlert, Clock } from "lucide-react";
import { LocalTime } from "@/components/shared/local-time";
import type { ScheduleProblem } from "@/lib/cms/calendar/load-calendar";
import { lateReason, lateText } from "@/lib/cms/publish/schedule-notice";

function Problem({ title, live, due, id, notice }: ScheduleProblem) {
  const failed = notice.kind === "failed";
  const Icon = failed ? CircleAlert : Clock;
  const what = live ? "The planned update" : "This";
  return (
    <li className="relative flex gap-3 px-4 py-3 text-sm hover:bg-amber-500/5">
      <Icon className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400" aria-hidden />
      <div className="min-w-0 space-y-0.5">
        <Link
          href={`/content/${id}`}
          className="block font-medium break-words after:absolute after:inset-0 focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-ring/50"
        >
          {title.trim() || <em className="text-muted-foreground">Untitled</em>}
        </Link>
        <p className="text-muted-foreground">
          {failed ? (
            <>
              {what} didn&apos;t go live{due ? <> on <LocalTime iso={due} format="weekday" /></> : " at its scheduled time"}.{" "}
              {live ? "The page stayed as it was." : "It's a draft again."} {notice.reason}
            </>
          ) : (
            <>
              {lateText(notice.minutes, `${what} should`)}. {lateReason(notice)}
            </>
          )}
        </p>
      </div>
    </li>
  );
}

/** Every schedule that failed or is late, from any day. Nothing when all is well. */
export function ScheduleProblems({ problems }: { problems: ScheduleProblem[] }) {
  if (problems.length === 0) return null;
  return (
    <section aria-labelledby="calendar-problems" className="rounded-xl border border-amber-500/50 bg-amber-500/5">
      <h2 id="calendar-problems" className="border-b border-amber-500/50 px-4 py-3 text-sm font-medium">
        {problems.length === 1 ? "1 post didn't go live on time" : `${problems.length} posts didn't go live on time`}
      </h2>
      <ul className="divide-y divide-amber-500/30">
        {problems.map((problem) => (
          <Problem key={problem.id} {...problem} />
        ))}
      </ul>
    </section>
  );
}
