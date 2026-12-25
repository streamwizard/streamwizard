import type { AutoModCategory } from "@repo/twitch-api";
import { AUTOMOD_CATEGORIES, BLOCKED_TERM_LIMITS, twitchAutoModLevel, twitchAutoModMessage, twitchBlockedTerm } from "@repo/workflows/catalog/twitch-automod";
import { defineHandler } from "../types";
import { helixStatus, twitchFailure } from "./errors";
import { answerWasLost, sendAgain } from "./once";
import { stepText } from "./text";

/** The body Update AutoMod Settings gets: the overall level, or every category's. */
export function autoModSettings(config: Record<string, unknown>): { overall_level: number } | Partial<Record<AutoModCategory, number>> {
  if (config.mode !== "categories") return { overall_level: Number(config.level ?? 0) };
  return Object.fromEntries(AUTOMOD_CATEGORIES.map((c) => [c.key, Number(config[`cat_${c.key}`] ?? 0)]));
}

export const autoModLevelHandler = defineHandler(twitchAutoModLevel, async ({ config, ctx, services }) => {
  try {
    await services.twitch(ctx.broadcasterId).moderation.setAutoModSettings(autoModSettings(config));
  } catch (error) {
    return twitchFailure(error, "AutoMod change");
  }
  if (config.mode === "categories") return { ok: true, message: "Set AutoMod's levels per category" };
  return { ok: true, message: config.level === "0" ? "Turned AutoMod off" : `Set AutoMod to level ${config.level}` };
});

export const autoModMessageHandler = defineHandler(twitchAutoModMessage, async ({ config, scope, ctx, services }) => {
  const event = scope.event as { messageId?: unknown; reason?: unknown } | null;
  const messageId = typeof event?.messageId === "string" && typeof event?.reason === "string" ? event.messageId : "";
  if (!messageId) return { skip: "There was no held message: this only works with the AutoMod trigger." };
  const allow = config.action === "allow";
  try {
    const { moderation } = services.twitch(ctx.broadcasterId);
    await sendAgain({ ctx, services }, () => moderation.resolveHeldMessage(messageId, allow));
  } catch (error) {
    // 400: a mod already decided, or it expired. 404: gone.
    const status = helixStatus(error);
    if (status === 400 || status === 404) {
      const lost = await answerWasLost({ ctx, services });
      return { skip: lost ? "That message is decided or expired, but we didn't hear whether this step or someone else did it." : "That message was already decided or expired." };
    }
    return twitchFailure(error, "Held message");
  }
  return { ok: true, message: allow ? "Let the message in" : "Denied the message" };
});

export const blockedTermHandler = defineHandler(twitchBlockedTerm, async ({ config, scope, ctx, services }) => {
  const term = stepText(config.term, scope, false, BLOCKED_TERM_LIMITS.max).trim();
  if (term.length < BLOCKED_TERM_LIMITS.min) return { skip: `A blocked term needs at least ${BLOCKED_TERM_LIMITS.min} characters.` };
  const moderation = services.twitch(ctx.broadcasterId).moderation;
  try {
    if (config.state === "add") {
      await moderation.addBlockedTerm(term);
      return { ok: true, message: `Blocked "${term}"` };
    }
    const match = await moderation.findBlockedTerm(term);
    if (match) await sendAgain({ ctx, services }, () => moderation.removeBlockedTerm(match.id), 404);
    else if (!(await answerWasLost({ ctx, services }))) return { skip: `"${term}" wasn't a blocked term.` };
  } catch (error) {
    if (helixStatus(error) === 400) return { skip: "Twitch refused that term: check its length and wildcards." };
    return twitchFailure(error, "Blocked term change");
  }
  return { ok: true, message: `Unblocked "${term}"` };
});
