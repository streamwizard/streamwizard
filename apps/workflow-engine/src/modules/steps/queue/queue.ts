import { QUEUE_LIMITS } from "@repo/schemas/viewer-queue";
import { queueEmpty, queueNext, queueOpen } from "@repo/workflows/catalog/queue";
import { pathEdgeKind } from "@repo/workflows/definition/schema";
import { toPlayers, turnTexts } from "@repo/workflows/events/queue";
import { stepText } from "../twitch/text";
import { defineHandler } from "../types";

export const queueOpenHandler = defineHandler(queueOpen, async ({ config, ctx, services: { queue } }) => {
  // Counted first: if this fails, the next try still sees whether the queue changed.
  const waiting = await queue.waiting(ctx.userId);
  const changed = await queue.setOpen(ctx.userId, config.to === "open");
  const now = config.to === "open" ? "open" : "closed";
  return {
    ok: true,
    message: changed ? `The queue is ${now}` : `The queue was already ${now}`,
    outputs: { waiting },
    way: pathEdgeKind(changed ? "done" : "already"),
  };
});

export const queueNextHandler = defineHandler(queueNext, async ({ config, scope, ctx, services: { queue } }) => {
  // What a mod types after !next can be anything: without a number it's as many as the streamer set.
  const typed = stepText(config.count, scope, false, 20).trim();
  const count = /^\d+$/.test(typed) ? Math.min(Math.max(Number(typed), 1), QUEUE_LIMITS.playersPerGame) : undefined;
  const taken = await queue.next(ctx.userId, count, ctx.idempotencyKey, ctx.chainDepth + 1);
  const texts = turnTexts(toPlayers(taken));
  const outputs = { ...texts, count: taken.length, waiting: await queue.waiting(ctx.userId) };
  if (taken.length === 0) return { ok: true, message: "Nobody is waiting", outputs, way: pathEdgeKind("nobody") };
  return { ok: true, message: `Up next: ${texts.names}`, outputs, way: pathEdgeKind("done") };
});

export const queueEmptyHandler = defineHandler(queueEmpty, async ({ ctx, services: { queue } }) => {
  const count = await queue.empty(ctx.userId);
  if (count === 0) return { ok: true, message: "Nobody was in the queue", outputs: { count }, way: pathEdgeKind("nobody") };
  return { ok: true, message: "Emptied the queue", outputs: { count }, way: pathEdgeKind("done") };
});
