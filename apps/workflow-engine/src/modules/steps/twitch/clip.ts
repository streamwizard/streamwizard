import { twitchClipFromVod, twitchCreateClip } from "@repo/workflows/catalog/twitch-live";
import { defineHandler, StepError } from "../types";
import { helixStatus, isCooldown, isNotAllowed, twitchFailure } from "./errors";
import { answerLost, MAYBE_DONE } from "./once";
import { stepText } from "./text";

/** Twitch's longest clip title. */
const TITLE_MAX = 100;

const CLIPS_OFF = "Clips are turned off for this channel on Twitch.";

export const createClipHandler = defineHandler(twitchCreateClip, async ({ config, scope, ctx, services }) => {
  const title = config.title ? stepText(config.title, scope, false, TITLE_MAX) : "";
  let created: Awaited<ReturnType<ReturnType<typeof services.twitch>["clips"]["createClip"]>>;
  try {
    created = await services.twitch(ctx.broadcasterId).clips.createClip({ ...(title ? { title } : {}), duration: config.seconds });
  } catch (error) {
    // Helix answers 404 when the channel isn't live.
    if (helixStatus(error) === 404) return { skip: "Clips only work while you're live.", note: "clip_not_live" };
    if (helixStatus(error) === 400) return { skip: "Twitch didn't make the clip: the title may not be allowed, or your category can't be clipped." };
    // Not later: it would be a clip of another moment.
    if (isCooldown(error)) return { skip: "Twitch didn't make the clip: too many clips in a short time." };
    if (isNotAllowed(error)) throw new StepError(CLIPS_OFF, false, { cause: error });
    if (answerLost(error)) return MAYBE_DONE;
    return twitchFailure(error, "Clip");
  }
  const id = created.data?.[0]?.id;
  if (!id) throw new StepError("Twitch didn't make the clip.", true);
  return { ok: true, message: "Created a clip", outputs: { clipId: id, clipUrl: `https://clips.twitch.tv/${id}` } };
});

/** Seconds from "1:23:45", "83:20" or "4980"; null when it isn't a time. */
export function parseVodTime(text: string): number | null {
  const parts = text.trim().split(":");
  if (parts.length > 3 || parts.some((p) => !/^\d+$/.test(p))) return null;
  return parts.reduce((total, part) => total * 60 + Number(part), 0);
}

/** A Helix VOD duration ("3h2m1s") in seconds. */
export function vodSeconds(duration: string): number {
  const match = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/.exec(duration);
  return match ? Number(match[1] ?? 0) * 3600 + Number(match[2] ?? 0) * 60 + Number(match[3] ?? 0) : 0;
}

export const clipFromVodHandler = defineHandler(twitchClipFromVod, async ({ config, scope, ctx, services }) => {
  const twitch = services.twitch(ctx.broadcasterId);
  const title = stepText(config.title, scope, false, TITLE_MAX).trim();
  if (!title) return { skip: "The clip had no title." };
  const endsAtText = config.endsAt ? stepText(config.endsAt, scope, false, 50) : "";
  const endsAt = endsAtText ? parseVodTime(endsAtText) : null;
  if (endsAtText && endsAt === null) return { skip: `"${endsAtText}" isn't a time like 1:23:45.` };
  const vodIdText = config.vodId ? stepText(config.vodId, scope, false, 100).trim().replace(/^.*\/videos\//, "") : "";
  if (vodIdText && !/^\d{1,20}$/.test(vodIdText)) return { skip: `"${vodIdText}" isn't a VOD id or link.` };
  let vod: Awaited<ReturnType<typeof twitch.videos.getVodById>>;
  try {
    vod = vodIdText ? await twitch.videos.getVodById(vodIdText) : (await twitch.videos.getVods({ user_id: ctx.broadcasterId, type: "archive", first: 1 })).data[0];
  } catch (error) {
    if (helixStatus(error) === 404) return { skip: "That VOD doesn't exist anymore." };
    return twitchFailure(error, "VOD lookup");
  }
  if (!vod || vod.user_id !== ctx.broadcasterId) return { skip: vodIdText ? "That isn't one of your VODs." : "You have no past broadcast to clip from." };
  const length = vodSeconds(vod.duration);
  const offset = Math.min(endsAt ?? length, length || Number.MAX_SAFE_INTEGER);
  if (offset < config.seconds) return { skip: "The clip would start before the VOD does." };
  let created: Awaited<ReturnType<typeof twitch.clips.createClipFromVod>>;
  try {
    created = await twitch.clips.createClipFromVod({ vod_id: vod.id, vod_offset: offset, duration: config.seconds, title });
  } catch (error) {
    // 400: not clippable (yet), or the title failed AutoMod. 404: the VOD is gone.
    const status = helixStatus(error);
    if (status === 400 || status === 404) return { skip: "Twitch couldn't clip that VOD: it may not be clippable yet, or the title was refused." };
    if (isNotAllowed(error)) throw new StepError(CLIPS_OFF, false, { cause: error });
    if (answerLost(error)) return MAYBE_DONE;
    return twitchFailure(error, "Clip");
  }
  const id = created.data?.[0]?.id;
  if (!id) throw new StepError("Twitch didn't make the clip.", true);
  return { ok: true, message: "Created a clip from your VOD", outputs: { clipId: id, clipUrl: `https://clips.twitch.tv/${id}` } };
});
