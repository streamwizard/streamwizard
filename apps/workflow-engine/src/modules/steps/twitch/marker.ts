import { twitchMarker } from "@repo/workflows/catalog/twitch";
import { defineHandler } from "../types";
import { helixStatus, twitchFailure } from "./errors";
import { stepText } from "./text";

export const markerHandler = defineHandler(twitchMarker, async ({ config, scope, ctx, services }) => {
  const description = config.description ? stepText(config.description, scope, ctx.test, 140) : undefined;
  try {
    await services.twitch(ctx.broadcasterId).markers.createMarker(description);
  } catch (error) {
    // Helix answers 404 when the channel isn't live, has VODs off, or went live seconds ago.
    if (helixStatus(error) === 404) return { skip: "Markers only work while you're live.", note: "marker_not_live" };
    return twitchFailure(error, "Stream marker");
  }
  return { ok: true, message: "Added a stream marker" };
});
