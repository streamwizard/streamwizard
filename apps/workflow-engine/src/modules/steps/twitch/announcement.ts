import { twitchAnnouncement } from "@repo/workflows/catalog/twitch";
import { defineHandler } from "../types";
import { twitchFailure } from "./errors";
import { stepText } from "./text";

export const announcementHandler = defineHandler(twitchAnnouncement, async ({ config, scope, ctx, services }) => {
  const message = stepText(config.message, scope, ctx.test);
  if (message === "" || message === "[test] ") return { skip: "The message was empty." };
  try {
    await services.twitch(ctx.broadcasterId).chat.sendAnnouncement(message, config.color);
  } catch (error) {
    return twitchFailure(error, "Announcement");
  }
  return { ok: true, message: "Sent an announcement" };
});
