import { overlayShowMessage } from "@repo/workflows/catalog/overlay";
import { stepText } from "../twitch/text";
import { defineHandler } from "../types";
import { deliverToPlayer } from "./deliver";

export const showMessageHandler = defineHandler(overlayShowMessage, async ({ config, scope, ctx, services }) => {
  // Overlay text isn't chat: no [test] tag, the editor preview marks test runs itself.
  const text = config.text ? stepText(config.text, scope, false) : "";
  const imageUrl = config.imageUrl || null;
  if (!text && !imageUrl) return { skip: "There was nothing to show." };
  return deliverToPlayer(
    services,
    ctx,
    {
      command: "show_message",
      itemId: config.overlayItemId,
      runId: ctx.runId,
      seq: ctx.seq,
      test: ctx.test,
      maxDurationMs: config.seconds * 1000,
      text,
      imageUrl,
    },
    "Showed it in your overlay",
  );
});
