import type { SupabaseClient } from "@supabase/supabase-js";
import { withKnownType, type ContentType } from "@repo/cms";
import { reportError } from "@repo/sentry";
import {
  listCmsPlannedUpdates,
  listCmsScheduledPosts,
  listCmsScheduleProblems,
} from "@repo/supabase/queries/cms/schedule";
import { listCmsFirstPublishes, listCmsVersionsPutLive } from "@repo/supabase/queries/cms/went-live";
import type { Database } from "@repo/supabase/types/supabase";
import { minutesLate, scheduleNotice, type ScheduleNotice } from "@/lib/cms/publish/schedule-notice";
import type { CalendarEntry } from "./entries";
import { momentsToLoad } from "./period";

export interface ScheduleProblem {
  id: string;
  type: ContentType;
  title: string;
  /** On the site now, so it is an update that failed or is late. */
  live: boolean;
  /** When it should have gone live, if that is still known. */
  due: string | null;
  notice: ScheduleNotice;
}

const known = <Row extends { type: unknown }>(rows: readonly Row[] | null) =>
  withKnownType(rows ?? [], (unknown) => reportError(unknown, "cms.calendar"));

/**
 * Server-only: what goes live and what went live in a period, a bit more than
 * that because the browser decides on which day it falls, and every schedule
 * that went wrong, from whatever period.
 */
export async function loadCalendar(
  client: SupabaseClient<Database>,
  from: string | null,
  now: number,
): Promise<{ entries: CalendarEntry[]; problems: ScheduleProblem[] }> {
  const range = momentsToLoad(from, now);
  const [scheduled, planned, wrong, firstPublishes, putLive] = await Promise.all([
    listCmsScheduledPosts(client, range),
    listCmsPlannedUpdates(client, range),
    listCmsScheduleProblems(client, new Date(now).toISOString()),
    listCmsFirstPublishes(client, range),
    listCmsVersionsPutLive(client, range),
  ]);
  if (scheduled.error) throw scheduled.error;
  if (planned.error) throw planned.error;
  if (wrong.error) throw wrong.error;

  const problems = known(wrong.data).flatMap((post): ScheduleProblem[] => {
    const notice = scheduleNotice(post, post.failure, now);
    if (!notice) return [];
    const due = notice.kind === "failed" ? notice.missedAt : post.publish_at;
    return [{ id: post.id, type: post.type, title: post.title, live: post.status === "published", due, notice }];
  });

  const entries: CalendarEntry[] = [
    ...known(scheduled.data).map(({ publish_at, ...post }) => ({
      ...post,
      kind: "scheduled" as const,
      at: publish_at!,
      lateMinutes: minutesLate({ status: "scheduled", planned_revision_id: null, publish_at }, now),
      reason: null,
    })),
    ...known(planned.data).map(({ publish_at, revision_id, ...post }) => ({
      ...post,
      kind: "planned" as const,
      at: publish_at,
      lateMinutes: minutesLate({ status: "published", planned_revision_id: revision_id, publish_at }, now),
      reason: null,
    })),
    ...known(firstPublishes).map(({ first_published_at, ...post }) => ({
      ...post,
      kind: "live" as const,
      at: first_published_at,
      lateMinutes: null,
      reason: null,
    })),
    ...known(putLive.map(({ created_at, post: { published, ...post } }) => ({ ...post, ...published, at: created_at })))
      .filter((post) => Date.parse(post.at) !== Date.parse(post.first_published_at))
      .map(({ id, type, title, at }) => ({ id, type, title, kind: "updated" as const, at, lateMinutes: null, reason: null })),
    ...problems.flatMap(({ id, type, title, due, notice }) =>
      notice.kind === "failed" && due
        ? [{ id, type, title, kind: "failed" as const, at: due, lateMinutes: null, reason: notice.reason }]
        : [],
    ),
  ];
  return { entries, problems };
}
