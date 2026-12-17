import { isHttpClientError } from "@repo/sentry/safe-error";
import { twitchMarker } from "@repo/workflows/catalog/twitch";
import { defineHandler } from "../types";
import { twitchFailure } from "./errors";
import { stepText } from "./text";

/** Helix answers 404 when the channel isn't live, has VODs off, or went live seconds ago. */
function notLive(error: unknown): boolean {
  return isHttpClientError(error) && (error as { response?: { status?: number } }).response?.status === 404;
}

export const markerHandler = defineHandler(twitchMarker, async ({ config, scope, ctx, services }) => {
  const description = config.description ? stepText(config.description, scope, ctx.test, 140) : undefined;
  try {
    await services.twitch(ctx.broadcasterId).markers.createMarker(description);
  } catch (error) {
    if (notLive(error)) return { skip: "Markers only work while you're live (with VODs on, after the first few seconds of a stream)." };
    return twitchFailure(error, "Stream marker");
  }
  return { ok: true, message: "Added a stream marker" };
});
