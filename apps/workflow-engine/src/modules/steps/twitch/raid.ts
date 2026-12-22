import { twitchCancelRaid, twitchStartRaid } from "@repo/workflows/catalog/twitch-live";
import { defineHandler } from "../types";
import { helixStatus, twitchFailure } from "./errors";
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
    await twitch.raids.startRaid(targetId);
  } catch (error) {
    // 409: a raid is already counting down.
    if (helixStatus(error) === 409) return { skip: "A raid is already counting down." };
    return twitchFailure(error, "Raid");
  }
  return { ok: true, message: "Started the raid" };
});

export const cancelRaidHandler = defineHandler(twitchCancelRaid, async ({ ctx, services }) => {
  try {
    await services.twitch(ctx.broadcasterId).raids.cancelRaid();
  } catch (error) {
    // 404: no raid to cancel.
    if (helixStatus(error) === 404) return { skip: "There was no raid counting down." };
    return twitchFailure(error, "Raid cancel");
  }
  return { ok: true, message: "Cancelled the raid" };
});
