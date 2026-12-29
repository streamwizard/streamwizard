import { TIMER_LIMITS } from "@repo/schemas/chat-timers";
import { timerSwitch } from "@repo/workflows/catalog/timer";
import { pathEdgeKind } from "@repo/workflows/definition/schema";
import { stepText } from "../twitch/text";
import { defineHandler } from "../types";

export const timerSwitchHandler = defineHandler(timerSwitch, async ({ config, scope, ctx, services }) => {
  // One more than a name can have, so a longer one never finds the timer it starts with.
  const typed = stepText(config.name, scope, false, TIMER_LIMITS.name + 1).replace(/\s+/g, " ").trim();
  const name = typed === "" ? null : await services.switchTimer(ctx.userId, typed, config.to === "on");
  if (name === null) return { ok: true, message: `There's no timer "${typed}"`, outputs: { name: typed }, way: pathEdgeKind("missing") };
  return { ok: true, message: `Timer "${name}" is ${config.to}`, outputs: { name }, way: pathEdgeKind("done") };
});
