import { twitchCancelScheduled, twitchScheduleStream, twitchVacation } from "@repo/workflows/catalog/twitch-schedule";
import { nextScheduleTime } from "@repo/workflows/schedule/schedule";
import { defineHandler, StepError } from "../types";
import { helixStatus, isNotAllowed, twitchFailure } from "./errors";
import { firstSentAt, sendAtMostOnce, sendOnce } from "./once";
import { stepText } from "./text";

/** Twitch's longest schedule title. */
const TITLE_MAX = 140;

export const scheduleStreamHandler = defineHandler(twitchScheduleStream, async ({ config, scope, ctx, services }) => {
  const twitch = services.twitch(ctx.broadcasterId);
  const title = config.title ? stepText(config.title, scope, false, TITLE_MAX) : "";
  const categoryName = config.category ? stepText(config.category, scope, false, 200) : "";
  let categoryId: string | undefined;
  if (categoryName) {
    try {
      const found = await twitch.search.searchCategories(categoryName, 10);
      categoryId = (found.find((c) => c.name.toLowerCase() === categoryName.toLowerCase()) ?? found[0])?.id;
    } catch (error) {
      return twitchFailure(error, "Category search");
    }
  }
  // As the first try worked it out: once that time has come, "next" is a week later.
  const start = nextScheduleTime(config.when, new Date((await firstSentAt({ ctx, services })) ?? Date.now()));
  let segmentId: string;
  try {
    const segment = await sendOnce<{ id: string }>(
      { ctx, services },
      {
        // Two streams can't overlap, so one at this time is the one we sent.
        find: () =>
          twitch.schedule.findSegment((s) => Date.parse(s.start_time) === start.getTime(), new Date(start.getTime() - 60_000).toISOString()),
        send: () =>
          twitch.schedule.createSegment({
            start_time: start.toISOString(),
            timezone: config.when.timeZone,
            duration: config.minutes,
            is_recurring: config.recurring,
            ...(categoryId ? { category_id: categoryId } : {}),
            ...(title ? { title } : {}),
          }),
      },
    );
    segmentId = segment.id;
  } catch (error) {
    // 400: it overlaps another stream, or a one-off stream on a channel that isn't Affiliate or Partner.
    if (helixStatus(error) === 400) return { skip: "Twitch refused it: it may overlap another scheduled stream, or one-off streams need Affiliate or Partner." };
    if (isNotAllowed(error)) {
      throw new StepError("One-off streams on your schedule need Twitch Affiliate or Partner. A stream that repeats every week works without.", false, { cause: error });
    }
    return twitchFailure(error, "Schedule change");
  }
  return { ok: true, message: `Scheduled a stream for ${start.toISOString()}`, outputs: { startsAt: start.toISOString(), segmentId } };
});

export const cancelScheduledHandler = defineHandler(twitchCancelScheduled, async ({ config, scope, ctx, services }) => {
  const schedule = services.twitch(ctx.broadcasterId).schedule;
  const titleHas = config.titleHas ? stepText(config.titleHas, scope, false, 200).toLowerCase() : "";
  // A value that turned out empty would match every title, and cancel the wrong stream.
  if (config.titleHas && !titleHas) return { skip: "The title to look for was empty." };
  let next: Awaited<ReturnType<typeof schedule.findSegment>>;
  try {
    next = await schedule.findSegment(
      (s) => !s.canceled_until && Date.parse(s.start_time) > Date.now() && (!titleHas || (s.title ?? "").toLowerCase().includes(titleHas)),
    );
  } catch (error) {
    return twitchFailure(error, "Schedule lookup");
  }
  if (!next) return { skip: titleHas ? `There's no upcoming stream with "${titleHas}" in its title.` : "There's no upcoming stream on your schedule." };
  try {
    // At most once: this stream may be off the schedule by the next try, which would then cancel the one after it.
    await sendAtMostOnce({ ctx, services }, () => schedule.cancelSegment(next.id));
  } catch (error) {
    if (helixStatus(error) === 404) return { skip: "That stream was already gone from your schedule." };
    return twitchFailure(error, "Schedule change");
  }
  return { ok: true, message: `Canceled the stream of ${next.start_time}`, outputs: { startsAt: next.start_time } };
});

export const vacationHandler = defineHandler(twitchVacation, async ({ config, ctx, services }) => {
  const start = new Date(Date.now() + config.startInDays * 86_400_000);
  const vacation = config.state === "on" ? { start: start.toISOString(), end: new Date(start.getTime() + config.days * 86_400_000).toISOString() } : null;
  try {
    await services.twitch(ctx.broadcasterId).schedule.setVacation(vacation);
  } catch (error) {
    // 404: no schedule yet, so there's nothing to put on vacation.
    if (helixStatus(error) === 404) return { skip: "You don't have a Twitch schedule yet." };
    return twitchFailure(error, "Vacation mode");
  }
  return { ok: true, message: vacation ? `Vacation mode on for ${config.days} days` : "Vacation mode off" };
});
