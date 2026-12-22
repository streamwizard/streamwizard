import type { WorkflowOverlayClip } from "@repo/schemas/workflow-overlay";
import type { TwitchApi } from "@repo/twitch-api";
import { overlayPlayClip, type CLIP_PERIODS } from "@repo/workflows/catalog/overlay";
import { cutText } from "@repo/workflows/lib/text";
import { twitchFailure } from "../twitch/errors";
import { stepText } from "../twitch/text";
import { defineHandler, type StepResult } from "../types";
import { deliverToPlayer } from "./deliver";

const PERIOD_DAYS: Record<(typeof CLIP_PERIODS)[number], number | null> = {
  "7d": 7,
  "30d": 30,
  "90d": 90,
  "365d": 365,
  all: null,
};

/** Twitch's top clips come sorted by views; one of the best ten is picked at random. */
const TOP = 10;
/** Time for the embed to load before the clip starts. */
const LOAD_MS = 3000;

/**
 * One of a channel's top clips no longer than `maxSeconds`, or null when it
 * has none. Exported for tests.
 */
export async function pickClip(
  twitch: TwitchApi,
  channelId: string,
  period: (typeof CLIP_PERIODS)[number],
  maxSeconds: number,
  now: number = Date.now(),
  random: () => number = Math.random,
): Promise<WorkflowOverlayClip | null> {
  const days = PERIOD_DAYS[period];
  const response = await twitch.clips.getClips({
    broadcaster_id: channelId,
    first: 50,
    // Without an end Twitch only looks at the first week after the start.
    ...(days === null ? {} : { started_at: new Date(now - days * 86_400_000).toISOString(), ended_at: new Date(now).toISOString() }),
  });
  const fitting = response.data.filter((clip) => clip.duration <= maxSeconds).slice(0, TOP);
  const clip = fitting[Math.floor(random() * fitting.length)];
  if (!clip) return null;
  return {
    id: clip.id,
    title: cutText(clip.title, 200),
    broadcasterName: cutText(clip.broadcaster_name, 100),
    durationSeconds: Math.min(120, clip.duration),
  };
}

export const playClipHandler = defineHandler(overlayPlayClip, async ({ config, scope, ctx, services }): Promise<StepResult> => {
  const channelId = config.channelId ? stepText(config.channelId, scope, false, 50) : ctx.broadcasterId;
  if (!/^\d{1,20}$/.test(channelId)) return { skip: "There was no channel to pick a clip from." };
  const caption = config.caption ? stepText(config.caption, scope, false) : "";

  let clip: WorkflowOverlayClip | null;
  try {
    clip = await pickClip(services.twitch(ctx.broadcasterId), channelId, config.period, config.maxClipSeconds);
  } catch (error) {
    return twitchFailure(error, "Clip lookup");
  }

  const base = { itemId: config.overlayItemId, runId: ctx.runId, seq: ctx.seq, test: ctx.test };
  if (clip) {
    const maxDurationMs = Math.min(60_000, Math.ceil(clip.durationSeconds * 1000) + LOAD_MS);
    return deliverToPlayer(services, ctx, { ...base, command: "play_clip", clip, caption, maxDurationMs }, `Played "${clip.title}"`);
  }
  if (config.whenNoClip === "skip" || !caption) return { skip: "That channel has no clips to play." };
  return deliverToPlayer(
    services,
    ctx,
    { ...base, command: "show_message", text: caption, imageUrl: null, maxDurationMs: 8000 },
    "No clips to play; showed the caption",
  );
});
