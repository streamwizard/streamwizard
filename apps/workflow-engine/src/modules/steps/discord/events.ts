import { DiscordApi, DiscordErrorCode } from "@repo/discord-api";
import { discordCreateEvent } from "@repo/workflows/catalog/discord-messages";
import { nextScheduleTime } from "@repo/workflows/schedule/schedule";
import { twitchFailure } from "../twitch/errors";
import { firstSentAt, sendOnce } from "../twitch/once";
import { defineDiscordHandler } from "./failures";
import { quietText } from "./message";
import { isNo } from "./once";
import { ownServer } from "./servers";
import { AUDIT_LOG_REASON } from "./services";

/** Discord's limits for an event. */
const NAME_MAX = 100;
const LOCATION_MAX = 100;
const DESCRIPTION_MAX = 1000;

/** Discord may take out what nobody sees, so a name is compared without it. */
const visible = (name: string) => name.replace(/[\p{C}\s]+/gu, "");

export const createEventHandler = defineDiscordHandler(
  discordCreateEvent,
  {
    what: "adding the event",
    needs: "Create Events in your Discord server",
    refusals: { [DiscordErrorCode.MaxScheduledEvents]: "Your Discord server has 100 events that aren't over yet, and Discord allows no more. Delete one first." },
  },
  async ({ config, scope, ctx, services, discord }) => {
    const server = await ownServer(discord, ctx.userId, { picked: config.serverId, eventServerId: ctx.eventServerId });
    const name = quietText(config.name, scope, NAME_MAX);
    if (!name) return { skip: "The event's name was empty." };
    let location = quietText(config.location, scope, LOCATION_MAX);
    if (!location) {
      try {
        const channel = await services.twitch(ctx.broadcasterId).search.lookupUser(ctx.broadcasterId);
        location = channel ? `https://www.twitch.tv/${channel.login}` : "Twitch";
      } catch (error) {
        return twitchFailure(error, "Looking up your channel");
      }
    }
    // As the first try worked it out: once that time has come, "next" is a week later.
    const start = nextScheduleTime(config.when, new Date((await firstSentAt({ ctx, services })) ?? Date.now()));
    const { events } = new DiscordApi({ guildId: server.id });

    const event = await sendOnce<{ id: string }>(
      { ctx, services },
      {
        isNo,
        find: async () =>
          (await events.list()).find(
            (made) =>
              (!discord.botId || made.creator_id === discord.botId) && visible(made.name) === visible(name) && Date.parse(made.scheduled_start_time) === start.getTime(),
          ) ?? null,
        send: () =>
          events.create({
            name,
            description: quietText(config.description, scope, DESCRIPTION_MAX),
            location,
            scheduled_start_time: start.toISOString(),
            scheduled_end_time: new Date(start.getTime() + config.minutes * 60_000).toISOString(),
            reason: AUDIT_LOG_REASON,
          }),
      },
    );
    return {
      ok: true,
      message: `Added an event for ${start.toISOString()} in ${server.name}`,
      outputs: { url: `https://discord.com/events/${server.id}/${event.id}`, startsAt: start.toISOString() },
    };
  },
);
