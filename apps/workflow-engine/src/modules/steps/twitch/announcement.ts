import { twitchAnnouncement } from "@repo/workflows/catalog/twitch";
import type { z } from "zod";
import { defineHandler, type StepInput, type StepResult } from "../types";
import { helixStatus, twitchFailure } from "./errors";
import { sendAtMostOnce } from "./once";
import { stepText } from "./text";

export const announcementHandler = defineHandler(twitchAnnouncement, ({ config, ...input }) => announce(input, config));

/** Fills in a text and highlights it in the streamer's chat. */
export async function announce({ scope, ctx, services }: Omit<StepInput<unknown>, "config">, config: z.infer<typeof twitchAnnouncement.config>): Promise<StepResult> {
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
}
