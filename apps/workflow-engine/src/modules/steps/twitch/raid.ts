import { twitchCancelRaid, twitchStartRaid } from "@repo/workflows/catalog/twitch-live";
import { defineHandler } from "../types";
import { helixStatus, isCooldown, twitchFailure } from "./errors";
import { sendAgain, sendAtMostOnce } from "./once";
import { stepNamedPersonId, stepText } from "./text";

/** A Twitch username as typed: "@Some Name" becomes "somename". */
const LOGIN = /^[a-z0-9_]{1,25}$/;

export const startRaidHandler = defineHandler(twitchStartRaid, async ({ config, scope, ctx, services }) => {
  const raw = stepText(config.to, scope, false, 50);
  const twitch = services.twitch(ctx.broadcasterId);
  let targetId = stepNamedPersonId(config.to, scope) ?? (/^\d{1,20}$/.test(raw) ? raw : null);
  if (!targetId) {
    const login = raw.replace(/^@/, "").replace(/\s+/g, "").toLowerCase();
    if (!LOGIN.test(login)) return { skip: `"${raw}" isn't a Twitch channel name.` };
    try {
      targetId = (await twitch.search.lookupUserByLogin(login))?.id ?? null;
    } catch (error) {
      return twitchFailure(error, "Channel lookup");
    }
    if (!targetId) return { skip: `There's no Twitch channel called ${raw}.` };
  }
  if (targetId === ctx.broadcasterId) return { skip: "You can't raid your own channel." };
  try {
    // At most once: the streamer may have cancelled the first one by the next try, or be raiding already.
    await sendAtMostOnce({ ctx, services }, () => twitch.raids.startRaid(targetId));
  } catch (error) {
    // 409: a raid is already counting down.
    const status = helixStatus(error);
    if (status === 409) return { skip: "A raid is already counting down." };
    // 400: their settings, a block, or too many viewers. 404: no such channel.
    if (status === 400) return { skip: "Twitch didn't start the raid: that channel may not take raids from you, or you have too many viewers for it." };
    if (status === 404) return { skip: "That channel doesn't exist anymore." };
    // Not later: by then the moment to raid has passed.
    if (isCooldown(error)) return { skip: "Twitch didn't start the raid: you started too many in a short time." };
    return twitchFailure(error, "Raid");
  }
  return { ok: true, message: "Started the raid" };
});

export const cancelRaidHandler = defineHandler(twitchCancelRaid, async ({ ctx, services }) => {
  try {
    const { raids } = services.twitch(ctx.broadcasterId);
    await sendAgain({ ctx, services }, () => raids.cancelRaid(), 404);
  } catch (error) {
    // 404: no raid to cancel.
    if (helixStatus(error) === 404) return { skip: "There was no raid counting down." };
    // Not later: it could cancel the next raid.
    if (isCooldown(error)) return { skip: "Twitch didn't cancel the raid: you started or cancelled too many in a short time." };
    return twitchFailure(error, "Raid cancel");
  }
  return { ok: true, message: "Cancelled the raid" };
});
