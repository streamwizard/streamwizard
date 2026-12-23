import { Suspense } from "react";
import type { Metadata } from "next";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { Skeleton } from "@repo/ui/components/ui/skeleton";
import { CalendarDays } from "@/components/content/calendar/calendar-days";
import { ReadyDrafts } from "@/components/content/calendar/ready-drafts";
import { ScheduleProblems } from "@/components/content/calendar/schedule-problems";
import { PageHeader } from "@/components/shared/page/page-header";
import { assertAdmin } from "@/lib/auth/assert-admin";
import { loadCalendar } from "@/lib/cms/calendar/load-calendar";
import { readFrom } from "@/lib/cms/calendar/period";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Content calendar" };

export default async function ContentCalendarPage({
  searchParams,
}: {
  searchParams: Promise<{ from?: string | string[] }>;
}) {
  const from = readFrom((await searchParams).from);
  const now = new Date();
  const [, { entries, problems }] = await Promise.all([
    assertAdmin(),
    loadCalendar(supabaseAdmin, from, now.getTime()),
  ]);

  return (
    <div className="flex flex-col gap-6">
      <PageHeader title="Calendar" description="What goes live, what went live, and which drafts only miss a date." />
      <ScheduleProblems problems={problems} />
      <CalendarDays entries={entries} from={from} now={now.toISOString()} />
      <section aria-labelledby="ready-drafts" className="space-y-3">
        <div>
          <h2 id="ready-drafts" className="font-medium">
            Ready, no date yet
          </h2>
          <p className="text-sm text-muted-foreground">
            Drafts that pass every check you need to publish. Open one to schedule it.
          </p>
        </div>
        <Suspense fallback={<Skeleton className="h-24 w-full" />}>
          <ReadyDrafts />
        </Suspense>
      </section>
    </div>
  );
}
