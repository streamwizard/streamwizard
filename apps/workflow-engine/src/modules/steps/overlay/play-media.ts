import { WORKFLOW_PLAYER_MAX_MS } from "@repo/schemas/workflow-overlay";
import { overlayPlaySound, overlayPlayVideo } from "@repo/workflows/catalog/overlay";
import { stepText } from "../twitch/text";
import { defineHandler, type StepContext } from "../types";
import { deliverToPlayer } from "./deliver";

function commandBase(ctx: StepContext, config: { overlayItemId: string; volume: number }) {
  return { itemId: config.overlayItemId, runId: ctx.runId, seq: ctx.seq, test: ctx.test, volume: config.volume / 100 };
}

// The engine can't know how long a file is: the player stops when it ends, or at the limit.

export const playSoundHandler = defineHandler(overlayPlaySound, ({ config, ctx, services }) =>
  deliverToPlayer(
    services,
    ctx,
    { ...commandBase(ctx, config), command: "play_sound", soundUrl: config.soundUrl, maxDurationMs: WORKFLOW_PLAYER_MAX_MS },
    "Played the sound in your overlay",
  ),
);

export const playVideoHandler = defineHandler(overlayPlayVideo, ({ config, scope, ctx, services }) =>
  deliverToPlayer(
    services,
    ctx,
    {
      ...commandBase(ctx, config),
      command: "play_video",
      videoUrl: config.videoUrl,
      caption: config.caption ? stepText(config.caption, scope, false) : "",
      maxDurationMs: config.maxSeconds * 1000,
    },
    "Played the video in your overlay",
  ),
);
