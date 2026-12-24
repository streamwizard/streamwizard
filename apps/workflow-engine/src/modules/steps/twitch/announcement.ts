import { twitchAnnouncement } from "@repo/workflows/catalog/twitch";
import { defineHandler } from "../types";
import { helixStatus, twitchFailure } from "./errors";
import { sendAtMostOnce } from "./once";
import { stepText } from "./text";

export const announcementHandler = defineHandler(twitchAnnouncement, async ({ config, scope, ctx, services }) => {
  const message = stepText(config.message, scope, ctx.test);
  if (message === "" || message === "[test] ") return { skip: "The message was empty." };
  try {
    await sendAtMostOnce({ ctx, services }, () => services.twitch(ctx.broadcasterId).chat.sendAnnouncement(message, config.color));
  } catch (error) {
    // 400: the text didn't pass Twitch's check.
    if (helixStatus(error) === 400) return { skip: "Twitch refused that announcement: the text may not be allowed." };
    return twitchFailure(error, "Announcement");
  }
  return { ok: true, message: "Sent an announcement" };
});
