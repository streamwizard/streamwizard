"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { transition, type ContentStatus } from "@repo/cms";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import {
  dismissCmsScheduleFailure,
  moveCmsPlannedUpdate,
  scheduleCmsContent,
  unscheduleCmsContent,
} from "@repo/supabase/queries/cms/schedule";
import { logPlatformEvent } from "@repo/supabase/queries/platform/events";
import { logged } from "@/lib/admin-log/logged";
import { CmsError, parseCmsInput, readDone, requireCmsAdmin, toCmsActionError, type CmsActionResult } from "@/lib/cms/action";
import {
  assertPublishable,
  eventBase,
  loadForMove,
  moveSchema,
  refreshAdmin,
  throwDbError,
  type PublishResult,
} from "@/lib/cms/publish/move-post";
import { cmsIdSchema } from "@/schemas/cms";

// Planning that a post goes live later: a first publish, or an update to a
// live post. The rest-api scheduler does it at its time, on this admin's behalf.

const scheduleSchema = moveSchema.extend({ publishAt: z.iso.datetime({ offset: true, error: "Pick a date and time." }) });

/** What cms_unschedule returns. */
const unscheduledSchema = z.object({ lock_version: z.number() });
/** What cms_schedule and cms_move_planned_update return. */
const scheduledSchema = unscheduledSchema.extend({ publish_at: z.string() });

/** What the two actions that pick a time share: the post, when it goes live, and whether it may. */
async function readSchedule(rawId: string, rawLockVersion: number, rawPublishAt: string) {
  const actor = await requireCmsAdmin();
  const { id, lockVersion, publishAt } = parseCmsInput(scheduleSchema, {
    id: rawId,
    lockVersion: rawLockVersion,
    publishAt: rawPublishAt,
  });
  const row = await loadForMove(id, lockVersion);
  const when = new Date(publishAt);
  const move = transition(row.status as ContentStatus, "schedule", { now: new Date(), publishAt: when });
  if (!move.ok) throw new CmsError(move.error);
  return { actor, id, lockVersion, row, publishAt: when.toISOString(), update: row.status === "published" };
}

type Schedule = Awaited<ReturnType<typeof readSchedule>>;

async function scheduled({ actor, id, row, update }: Schedule, data: unknown): Promise<PublishResult> {
  const result = readDone(scheduledSchema, data);
  await logPlatformEvent(
    supabaseAdmin,
    {
      type: "content.scheduled",
      actorUserId: actor,
      payload: { ...(await eventBase(id, row, actor)), publish_at: result.publish_at, update },
    },
    "cms.schedule",
  );
  refreshAdmin(id);
  return { error: null, lockVersion: result.lock_version, url: null };
}

/**
 * Schedule a draft, or move a scheduled post to a new time. For a live post it
 * plans an update: the draft as it is saved now is what goes live. The publish
 * checks run now as well, so a post that can't go live isn't scheduled.
 */
export async function scheduleContentAction(
  rawId: string,
  rawLockVersion: number,
  rawPublishAt: string,
): Promise<PublishResult> {
  try {
    const schedule = await readSchedule(rawId, rawLockVersion, rawPublishAt);
    await assertPublishable(schedule.row);
    const { id, actor, lockVersion, publishAt } = schedule;
    const { data, error } = await logged(actor, "cms.schedule", { target: id }, () =>
      scheduleCmsContent(supabaseAdmin, id, actor, lockVersion, publishAt),
    );
    if (error) throwDbError(error);
    return await scheduled(schedule, data);
  } catch (error) {
    return {
      ...toCmsActionError(error, "schedule content", "Couldn't schedule it. Try again?"),
      lockVersion: null,
      url: null,
    };
  }
}

/** Another time for a planned update. What goes live stays the version that was planned, not the draft. */
export async function movePlannedUpdateAction(
  rawId: string,
  rawLockVersion: number,
  rawPublishAt: string,
): Promise<PublishResult> {
  try {
    const schedule = await readSchedule(rawId, rawLockVersion, rawPublishAt);
    const { id, actor, lockVersion, publishAt } = schedule;
    const { data, error } = await logged(actor, "cms.move-schedule", { target: id }, () =>
      moveCmsPlannedUpdate(supabaseAdmin, id, actor, lockVersion, publishAt),
    );
    if (error) throwDbError(error);
    return await scheduled(schedule, data);
  } catch (error) {
    return {
      ...toCmsActionError(error, "move planned update", "Couldn't change the time. Try again?"),
      lockVersion: null,
      url: null,
    };
  }
}

/** Drop the schedule: back to a draft. A live post stays live, without its planned update. */
export async function unscheduleContentAction(rawId: string, rawLockVersion: number): Promise<PublishResult> {
  try {
    const actor = await requireCmsAdmin();
    const { id, lockVersion } = parseCmsInput(moveSchema, { id: rawId, lockVersion: rawLockVersion });
    const row = await loadForMove(id, lockVersion);
    const move = transition(row.status as ContentStatus, "unschedule", { now: new Date() });
    if (!move.ok) throw new CmsError(move.error);

    const { data, error } = await logged(actor, "cms.unschedule", { target: id }, () =>
      unscheduleCmsContent(supabaseAdmin, id, actor, lockVersion),
    );
    if (error) throwDbError(error);
    const result = readDone(unscheduledSchema, data);

    await logPlatformEvent(
      supabaseAdmin,
      {
        type: "content.unscheduled",
        actorUserId: actor,
        payload: { ...(await eventBase(id, row, actor)), update: row.status === "published" },
      },
      "cms.unschedule",
    );
    refreshAdmin(id);
    return { error: null, lockVersion: result.lock_version, url: null };
  } catch (error) {
    return {
      ...toCmsActionError(error, "unschedule content", "Couldn't cancel the schedule. Try again?"),
      lockVersion: null,
      url: null,
    };
  }
}

/**
 * The admin has seen that a schedule failed: takes the banner off the post and
 * the badge off the list. No lock check, since the post itself doesn't change.
 */
export async function dismissScheduleFailureAction(rawId: string): Promise<CmsActionResult> {
  try {
    const actor = await requireCmsAdmin();
    const id = parseCmsInput(cmsIdSchema("That post doesn't exist anymore."), rawId);
    const { error } = await logged(actor, "cms.dismiss-schedule-failure", { target: id }, () => dismissCmsScheduleFailure(supabaseAdmin, id));
    if (error) throw error;
    revalidatePath("/content", "layout");
    return { error: null };
  } catch (error) {
    return toCmsActionError(error, "dismiss schedule failure", "Couldn't dismiss it. Try again?");
  }
}
