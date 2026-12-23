"use client";

import Link from "next/link";
import { CalendarDays as CalendarIcon, ChevronLeft, ChevronRight } from "lucide-react";
import { Button, Card, Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@repo/ui";
import { Skeleton } from "@repo/ui/components/ui/skeleton";
import { useHydrated } from "@/hooks/use-hydrated";
import { calendarDays, type CalendarEntry } from "@/lib/cms/calendar/entries";
import { addDays, calendarHref, dayOf, dayTitle, PERIOD_DAYS, periodTitle } from "@/lib/cms/calendar/period";
import { CalendarLine } from "./calendar-line";

interface CalendarDaysProps {
  entries: CalendarEntry[];
  /** The first day in the address. Null: today. */
  from: string | null;
  /** The server's clock, so a computer with a wrong one still gets the days that were loaded. */
  now: string;
}

const NAV_BUTTON = "h-11 md:h-9";

/**
 * What goes live and went live, day by day. The server can't know on which day
 * a moment falls for the person who is looking, so it writes no days at all
 * and the browser puts everything in its place.
 */
export function CalendarDays(props: CalendarDaysProps) {
  if (!useHydrated()) {
    return (
      <div className="space-y-4" aria-hidden>
        <Skeleton className="h-9 w-full max-w-md" />
        <Skeleton className="h-24 w-full" />
        <Skeleton className="h-40 w-full" />
      </div>
    );
  }
  return <Period {...props} />;
}

function Period({ entries, from, now }: CalendarDaysProps) {
  const today = dayOf(now);
  const first = from ?? today;
  const days = calendarDays(entries, first, today);
  const past = addDays(first, PERIOD_DAYS) <= today;

  return (
    <section aria-labelledby="calendar-period" className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 id="calendar-period" aria-live="polite" className="font-medium tabular-nums">
            {periodTitle(first)}
          </h2>
          <p className="text-sm text-muted-foreground">
            In your time zone, {Intl.DateTimeFormat().resolvedOptions().timeZone.replaceAll("_", " ")}.
          </p>
        </div>
        <nav aria-label="Period" className="flex flex-wrap items-center gap-2">
          <Button variant="outline" className={NAV_BUTTON} asChild>
            <Link href={calendarHref(addDays(first, -PERIOD_DAYS), today)}>
              <ChevronLeft aria-hidden />
              Earlier
            </Link>
          </Button>
          {first !== today && (
            <Button variant="outline" className={NAV_BUTTON} asChild>
              <Link href={calendarHref(today, today)}>Today</Link>
            </Button>
          )}
          <Button variant="outline" className={NAV_BUTTON} asChild>
            <Link href={calendarHref(addDays(first, PERIOD_DAYS), today)}>
              Later
              <ChevronRight aria-hidden />
            </Link>
          </Button>
        </nav>
      </div>

      {days.some((day) => day.entries.length > 0) ? (
        <Card className="gap-0 divide-y overflow-hidden py-0">
          {days.map(({ day, entries: lines }) => (
            <section key={day} aria-labelledby={`day-${day}`} className="md:grid md:grid-cols-[17rem_minmax(0,1fr)]">
              <h3 id={`day-${day}`} className="bg-muted/50 px-4 py-2 text-sm font-medium md:bg-transparent md:py-3">
                {dayTitle(day, today)}
              </h3>
              {lines.length > 0 ? (
                <ul className="divide-y">
                  {lines.map((entry) => (
                    <CalendarLine key={`${entry.kind} ${entry.id}`} entry={entry} />
                  ))}
                </ul>
              ) : (
                <p className="px-4 py-3 text-sm text-muted-foreground">Nothing on this day.</p>
              )}
            </section>
          ))}
        </Card>
      ) : (
        <Empty className="border">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <CalendarIcon />
            </EmptyMedia>
            <EmptyTitle>{past ? "Nothing went live" : "Nothing planned"}</EmptyTitle>
            <EmptyDescription>
              {past
                ? "No post went live or changed in these four weeks."
                : "These four weeks are empty. Pick a time for a post in its editor, with Schedule."}
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      )}
      <p className="text-xs text-muted-foreground">
        &quot;Went live&quot; is the first time a post was on the site. &quot;Updated&quot; is the last time that day a
        new version went on the site, small fixes included. Posts that aren&apos;t on the site anymore are left out.
      </p>
    </section>
  );
}
