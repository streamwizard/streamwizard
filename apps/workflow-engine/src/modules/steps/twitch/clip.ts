import { twitchCreateClip } from "@repo/workflows/catalog/twitch-live";
import { defineHandler, StepError } from "../types";
import { helixStatus, twitchFailure } from "./errors";
import { stepText } from "./text";

/** Twitch's longest clip title. */
const TITLE_MAX = 100;

export const createClipHandler = defineHandler(twitchCreateClip, async ({ config, scope, ctx, services }) => {
  const title = config.title ? stepText(config.title, scope, false, TITLE_MAX) : "";
  let created: Awaited<ReturnType<ReturnType<typeof services.twitch>["clips"]["createClip"]>>;
  try {
    created = await services.twitch(ctx.broadcasterId).clips.createClip({ ...(title ? { title } : {}), duration: config.seconds });
  } catch (error) {
    // Helix answers 404 when the channel isn't live.
    if (helixStatus(error) === 404) return { skip: "Clips only work while you're live.", note: "clip_not_live" };
    if (helixStatus(error) === 403) throw new StepError("Clips are turned off for this channel on Twitch.", false, { cause: error });
    return twitchFailure(error, "Clip");
  }
  const id = created.data?.[0]?.id;
  if (!id) throw new StepError("Twitch didn't make the clip. Trying again.", true);
  return { ok: true, message: "Created a clip", outputs: { clipId: id, clipUrl: `https://clips.twitch.tv/${id}` } };
});
