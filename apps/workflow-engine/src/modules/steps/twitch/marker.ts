import { twitchMarker } from "@repo/workflows/catalog/twitch";
import { defineHandler } from "../types";
import { twitchFailure } from "./errors";
import { stepText } from "./text";

export const markerHandler = defineHandler(twitchMarker, async ({ config, scope, ctx, services }) => {
  const description = config.description ? stepText(config.description, scope, ctx.test, 140) : undefined;
  try {
    await services.twitch(ctx.broadcasterId).markers.createMarker(description);
  } catch (error) {
    return twitchFailure(error, "Stream marker");
  }
  return { ok: true, message: "Added a stream marker" };
});
