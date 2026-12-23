import type { OverlayLiveOp } from "@repo/schemas/overlay-live";
import { overlayControlTimer, overlaySetText, overlaySetVisibility } from "@repo/workflows/catalog/overlay";
import { formatSeconds } from "@repo/workflows/catalog/flow";
import { stepText } from "../twitch/text";
import { defineHandler, type StepContext, type StepResult, type StepServices } from "../types";

const SKIPPED = {
  gone: "That element isn't in your overlays any more. Pick another one.",
  wrong_type: "That element can't be changed by this step. Pick another one.",
  not_started_by_workflow: "That timer counts by itself. Set it to \"Started by a workflow\" in your overlay.",
} as const;

async function changeElement(services: StepServices, ctx: StepContext, itemId: string, change: OverlayLiveOp, done: string): Promise<StepResult> {
  const outcome = await services.overlay.change(ctx.userId, itemId, change, ctx.idempotencyKey);
  return outcome === "ok" ? { ok: true, message: done } : { skip: SKIPPED[outcome] };
}

export const setVisibilityHandler = defineHandler(overlaySetVisibility, ({ config, ctx, services }) => {
  const done = { show: "Showed the element", hide: "Hid the element", toggle: "Switched the element" }[config.action];
  return changeElement(services, ctx, config.elementId, { op: config.action }, done);
});

export const setTextHandler = defineHandler(overlaySetText, ({ config, scope, ctx, services }) => {
  // Left empty in the settings means "put the designed text back"; a value that turns out empty is an empty text.
  if (config.text === "") return changeElement(services, ctx, config.elementId, { op: "set_text", text: null }, "Put the text back");
  const text = stepText(config.text, scope, false);
  return changeElement(services, ctx, config.elementId, { op: "set_text", text }, `Changed the text to: ${text}`);
});

export const controlTimerHandler = defineHandler(overlayControlTimer, ({ config, ctx, services }) => {
  const ms = config.seconds * 1000;
  const time = formatSeconds(config.seconds);
  const [change, done]: [OverlayLiveOp, string] = {
    start: [{ op: "timer_start" }, "Started the timer"],
    pause: [{ op: "timer_pause" }, "Paused the timer"],
    restart: [{ op: "timer_restart" }, "Restarted the timer"],
    add: [{ op: "timer_add", ms }, `Added ${time} to the timer`],
    remove: [{ op: "timer_add", ms: -ms }, `Took ${time} off the timer`],
  }[config.action] as [OverlayLiveOp, string];
  return changeElement(services, ctx, config.elementId, change, done);
});
