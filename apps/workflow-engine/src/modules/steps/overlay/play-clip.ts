import { ClipDownloadUrlSchema } from "@repo/schemas/workflow-overlay";
import { reportError } from "@repo/sentry";
import { createReportThrottle } from "@repo/sentry/throttle";
import type { TwitchApi } from "@repo/twitch-api";
import { overlayPlayClip, type CLIP_PERIODS } from "@repo/workflows/catalog/overlay";
import { cutText } from "@repo/workflows/lib/text";
import { helixStatus, twitchFailure } from "../twitch/errors";
import { stepText } from "../twitch/text";
import { defineHandler, type StepOutputValues, type StepResult } from "../types";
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
/** Time for the clip to load before it starts. */
const LOAD_MS = 3000;
/** Twitch's answers that say "not this clip": the channel never connected StreamWizard, or the clip can't be downloaded. */
const NO_DOWNLOAD = new Set([400, 401, 403, 404]);

type TwitchClip = Awaited<ReturnType<TwitchApi["clips"]["getClips"]>>["data"][number];

const allowReport = createReportThrottle({ intervalMs: 60 * 60_000 });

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
): Promise<TwitchClip | null> {
  const days = PERIOD_DAYS[period];
  const response = await twitch.clips.getClips({
    broadcaster_id: channelId,
    first: 50,
    // Without an end Twitch only looks at the first week after the start.
    ...(days === null ? {} : { started_at: new Date(now - days * 86_400_000).toISOString(), ended_at: new Date(now).toISOString() }),
  });
  const fitting = response.data.filter((clip) => clip.duration <= maxSeconds).slice(0, TOP);
  return fitting[Math.floor(random() * fitting.length)] ?? null;
}

/**
 * The clip's signed MP4, or null when there is none to get. The clip then
 * plays in Twitch's own player, so a failure here never stops the step.
 */
async function clipDownloadUrl(twitch: TwitchApi, channelId: string, clipId: string): Promise<string | null> {
  try {
    const answer = await twitch.clips.getClipDownloadUrl({ broadcaster_id: channelId, editor_id: channelId, clip_id: clipId });
    return ClipDownloadUrlSchema.safeParse(answer.data[0]?.landscape_download_url).data ?? null;
  } catch (error) {
    const expected = NO_DOWNLOAD.has(helixStatus(error) ?? 0);
    if (!expected && allowReport("clip-download")) reportError(error, "steps.clip_download");
    return null;
  }
}

/** The name of the clip's category, or null: the clip plays without it. */
async function categoryName(twitch: TwitchApi, gameId: string): Promise<string | null> {
  if (!gameId) return null;
  try {
    return (await twitch.search.lookupGame(gameId))?.name ?? null;
  } catch (error) {
    if (allowReport("clip-category")) reportError(error, "steps.clip_category");
    return null;
  }
}

/** The day a clip was made, written like the built-in date. */
function clipDate(createdAt: string, timeZone = "UTC"): string | null {
  const made = new Date(createdAt);
  if (Number.isNaN(made.getTime())) return null;
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(made);
}

export const playClipHandler = defineHandler(overlayPlayClip, async ({ config, scope, ctx, services }): Promise<StepResult> => {
  const channelId = config.channelId ? stepText(config.channelId, scope, false, 50) : ctx.broadcasterId;
  if (!/^\d{1,20}$/.test(channelId)) return { skip: "There was no channel to pick a clip from." };
  // The caption can use the clip's own values, so it is filled in once there is a clip, or none.
  const captionWith = (own: StepOutputValues) =>
    config.caption ? stepText(config.caption, { ...scope, steps: { ...scope.steps, [ctx.nodeId]: own } }, false) : "";

  const twitch = services.twitch(ctx.broadcasterId);
  let picked: TwitchClip | null;
  try {
    picked = await pickClip(twitch, channelId, config.period, config.maxClipSeconds);
  } catch (error) {
    return twitchFailure(error, "Clip lookup");
  }

  const base = { itemId: config.overlayItemId, runId: ctx.runId, seq: ctx.seq, test: ctx.test };
  if (picked) {
    const [downloadUrl, game] = await Promise.all([clipDownloadUrl(twitch, channelId, picked.id), categoryName(twitch, picked.game_id)]);
    const clip = {
      id: picked.id,
      title: cutText(picked.title, 200),
      broadcasterName: cutText(picked.broadcaster_name, 100),
      durationSeconds: Math.min(120, picked.duration),
      downloadUrl,
    };
    const outputs = {
      title: clip.title,
      game,
      seconds: Math.round(clip.durationSeconds),
      views: picked.view_count,
      date: clipDate(picked.created_at, scope.timeZone),
      url: picked.url,
      name: picked.creator_name || null,
      id: picked.creator_id || null,
    };
    const maxDurationMs = Math.min(60_000, Math.ceil(clip.durationSeconds * 1000) + LOAD_MS);
    const command = { ...base, command: "play_clip" as const, clip, caption: captionWith(outputs), maxDurationMs };
    const result = await deliverToPlayer(services, ctx, command, `Played "${clip.title}"`);
    return "ok" in result ? { ...result, outputs } : result;
  }
  const outputs = Object.fromEntries((overlayPlayClip.outputs ?? []).map((output) => [output.key, null]));
  const caption = captionWith(outputs);
  if (config.whenNoClip === "skip" || !caption) return { skip: "That channel has no clips to play." };
  const command = { ...base, command: "show_message" as const, text: caption, imageUrl: null, maxDurationMs: 8000 };
  const result = await deliverToPlayer(services, ctx, command, "No clips to play; showed the caption");
  return "ok" in result ? { ...result, outputs } : result;
});
