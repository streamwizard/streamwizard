import { twitchMarker } from "@repo/workflows/catalog/twitch";
import { defineHandler } from "../types";
import { helixStatus, isCooldown, twitchFailure } from "./errors";
import { answerLost, MAYBE_DONE } from "./once";
import { stepText } from "./text";

export const markerHandler = defineHandler(twitchMarker, async ({ config, scope, ctx, services }) => {
  const description = config.description ? stepText(config.description, scope, ctx.test, 140) : undefined;
  try {
    await services.twitch(ctx.broadcasterId).markers.createMarker(description);
  } catch (error) {
    // Helix answers 404 when the channel isn't live, has VODs off, or went live seconds ago.
    if (helixStatus(error) === 404) return { skip: "Markers only work while you're live.", note: "marker_not_live" };
    // Not later: it would mark another moment.
    if (isCooldown(error)) return { skip: "Twitch didn't add the marker: too many in a short time." };
    if (answerLost(error)) return MAYBE_DONE;
    return twitchFailure(error, "Stream marker");
  }
  return { ok: true, message: "Added a stream marker" };
});
