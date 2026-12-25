import { twitchBan, twitchModerator, twitchResolveUnbanRequest, twitchSuspicious } from "@repo/workflows/catalog/twitch-bans";
import { defineHandler } from "../types";
import { helixStatus, twitchFailure } from "./errors";
import { answerWasLost, sendAgain } from "./once";
import { botLeftAlone, stepPersonId, stepText } from "./text";

export const banHandler = defineHandler(twitchBan, async ({ config, scope, ctx, services }) => {
  const userId = stepPersonId(config.userId, scope);
  if (!userId) return { skip: `There was nobody to ${config.state}.` };
  if (userId === ctx.broadcasterId) return { skip: "You can't ban or unban yourself." };
  const bot = config.state === "ban" ? botLeftAlone(userId) : null;
  if (bot) return bot;
  const moderation = services.twitch(ctx.broadcasterId).moderation;
  try {
    if (config.state === "ban") {
      const reason = config.reason ? stepText(config.reason, scope, false) : "";
      await sendAgain({ ctx, services }, () => moderation.banUser({ userId, ...(reason ? { reason } : {}) }), 400);
    } else {
      await sendAgain({ ctx, services }, () => moderation.unbanUser(userId), 400);
    }
  } catch (error) {
    // 400: already banned, a mod (ban) or not banned (unban).
    if (helixStatus(error) === 400) return { skip: config.state === "ban" ? "Twitch didn't ban them: they may be a mod or already banned." : "They weren't banned." };
    return twitchFailure(error, config.state === "ban" ? "Ban" : "Unban");
  }
  return { ok: true, message: config.state === "ban" ? "Banned them" : "Unbanned them" };
});

export const moderatorHandler = defineHandler(twitchModerator, async ({ config, scope, ctx, services }) => {
  const userId = stepPersonId(config.userId, scope);
  if (!userId) return { skip: "There was nobody to change." };
  if (userId === ctx.broadcasterId) return { skip: "You're the broadcaster, not a mod." };
  const add = config.state === "add";
  const bot = add ? null : botLeftAlone(userId);
  if (bot) return bot;
  try {
    const { moderation } = services.twitch(ctx.broadcasterId);
    await sendAgain({ ctx, services }, () => moderation.setModerator(userId, add), 400);
  } catch (error) {
    const status = helixStatus(error);
    // 422: a VIP (take VIP away first) or the channel is at its mod limit. 400: already a mod, banned, or not a mod.
    if (status === 422) return { skip: "Twitch won't make them a mod: they may be a VIP (take VIP away first), or you're at the mod limit." };
    if (status === 400) return { skip: add ? "They're already a mod, or banned." : "They weren't a mod." };
    return twitchFailure(error, "Mod change");
  }
  return { ok: true, message: add ? "Made them a mod" : "Took mod away" };
});

export const suspiciousHandler = defineHandler(twitchSuspicious, async ({ config, scope, ctx, services }) => {
  const userId = stepPersonId(config.userId, scope);
  if (!userId) return { skip: "There was nobody to mark." };
  if (userId === ctx.broadcasterId) return { skip: "You can't mark yourself." };
  const bot = config.state === "clear" ? null : botLeftAlone(userId);
  if (bot) return bot;
  const status = config.state === "monitor" ? "ACTIVE_MONITORING" : config.state === "restrict" ? "RESTRICTED" : null;
  try {
    await services.twitch(ctx.broadcasterId).moderation.setSuspiciousStatus(userId, status);
  } catch (error) {
    // 400: a mod, or already that status.
    if (helixStatus(error) === 400) return { skip: "Twitch didn't change them: they may be a mod or already marked that way." };
    return twitchFailure(error, "Suspicious user change");
  }
  return { ok: true, message: { monitor: "Monitoring them", restrict: "Restricted them", clear: "Cleared their status" }[config.state] };
});

export const resolveUnbanRequestHandler = defineHandler(twitchResolveUnbanRequest, async ({ config, scope, ctx, services }) => {
  const event = scope.event as { requestId?: unknown } | null;
  const requestId = typeof event?.requestId === "string" ? event.requestId : "";
  if (!requestId) return { skip: "There was no unban request: this only works with the unban request trigger." };
  const note = config.note ? stepText(config.note, scope, ctx.test) : "";
  const approve = config.state === "approve";
  try {
    const { moderation } = services.twitch(ctx.broadcasterId);
    await sendAgain({ ctx, services }, () => moderation.resolveUnbanRequest({ requestId, approve, ...(note ? { resolutionText: note } : {}) }));
  } catch (error) {
    // 400 or 404: already answered, withdrawn, or gone.
    const status = helixStatus(error);
    if (status === 400 || status === 404) {
      const lost = await answerWasLost({ ctx, services });
      return { skip: lost ? "That unban request is answered or withdrawn, but we didn't hear whether this step or someone else did it." : "That unban request was already answered or withdrawn." };
    }
    return twitchFailure(error, "Unban request answer");
  }
  return { ok: true, message: approve ? "Approved the unban request" : "Denied the unban request" };
});
