import {
  twitchCharityNow,
  twitchGoalNow,
  twitchHypeTrainNow,
  twitchLatestFollower,
  twitchRandomChatter,
  twitchStreamNow,
  twitchTopCheerer,
} from "@repo/workflows/catalog/twitch-lookups";
import { STREAMWIZARD_BOT_USER_ID } from "@repo/twitch-api";
import { timeSince } from "@/lib/duration";
import { defineHandler, StepError } from "../types";
import { isNotAllowed, twitchFailure } from "./errors";

/** Whole percent of `part` in `whole`, 0 when there is no whole. */
export function percentOf(part: number, whole: number): number {
  return whole > 0 ? Math.floor((part / whole) * 100) : 0;
}

export const randomChatterHandler = defineHandler(twitchRandomChatter, async ({ config, ctx, services }) => {
  const starterId = config.skipStarter ? (ctx.person?.id ?? null) : null;
  let found: Awaited<ReturnType<ReturnType<typeof services.twitch>["chat"]["getChatters"]>>;
  try {
    found = await services.twitch(ctx.broadcasterId).chat.getChatters();
  } catch (error) {
    return twitchFailure(error, "Chatter list");
  }
  const pool = found.chatters.filter((c) => c.user_id !== ctx.broadcasterId && c.user_id !== STREAMWIZARD_BOT_USER_ID && c.user_id !== starterId);
  const pick = pool[Math.floor(Math.random() * pool.length)];
  if (!pick) return { skip: "There was nobody else in chat to pick." };
  return { ok: true, message: `Picked ${pick.user_name}`, outputs: { id: pick.user_id, name: pick.user_name, chatters: found.total } };
});

export const streamNowHandler = defineHandler(twitchStreamNow, async ({ ctx, services }) => {
  const twitch = services.twitch(ctx.broadcasterId);
  let stream: Awaited<ReturnType<typeof twitch.streams.getStreamWithAppToken>>;
  let channel: Awaited<ReturnType<typeof twitch.channels.getChannelInformation>>;
  try {
    [stream, channel] = await Promise.all([twitch.streams.getStreamWithAppToken(ctx.broadcasterId), twitch.channels.getChannelInformation(ctx.broadcasterId)]);
  } catch (error) {
    return twitchFailure(error, "Stream lookup");
  }
  // From the channel, not the stream: that one is empty offline, and says the old title for a while after a change.
  const info = {
    title: channel?.title ?? "",
    category: channel?.game_name ?? "",
    tags: (channel?.tags ?? []).join(", "),
    language: channel?.broadcaster_language ?? "",
  };
  if (!stream) return { ok: true, message: "You're offline", outputs: { live: false, viewers: 0, uptime: "", uptimeMinutes: 0, ...info } };
  const started = Date.parse(stream.started_at);
  const now = Date.now();
  return {
    ok: true,
    message: `Live with ${stream.viewer_count} viewers`,
    outputs: {
      live: true,
      viewers: stream.viewer_count,
      uptime: Number.isFinite(started) ? timeSince(new Date(started), now) : "",
      uptimeMinutes: Number.isFinite(started) ? Math.max(0, Math.floor((now - started) / 60_000)) : 0,
      ...info,
    },
  };
});

export const hypeTrainNowHandler = defineHandler(twitchHypeTrainNow, async ({ ctx, services }) => {
  let status: Awaited<ReturnType<ReturnType<typeof services.twitch>["hypeTrain"]["getStatus"]>>;
  try {
    status = await services.twitch(ctx.broadcasterId).hypeTrain.getStatus();
  } catch (error) {
    return twitchFailure(error, "Hype train lookup");
  }
  const now = status.current;
  return {
    ok: true,
    message: now ? `Hype train at level ${now.level}` : "No hype train running",
    outputs: {
      active: now !== null,
      level: now?.level ?? 0,
      percent: now ? percentOf(now.progress, now.goal) : 0,
      total: now?.total ?? 0,
      recordLevel: status.all_time_high?.level ?? 0,
      secondsLeft: now ? Math.max(0, Math.round((Date.parse(now.expires_at) - Date.now()) / 1000)) || 0 : 0,
    },
  };
});

export const goalNowHandler = defineHandler(twitchGoalNow, async ({ config, ctx, services }) => {
  let goals: Awaited<ReturnType<ReturnType<typeof services.twitch>["goals"]["getCreatorGoals"]>>;
  try {
    goals = await services.twitch(ctx.broadcasterId).goals.getCreatorGoals();
  } catch (error) {
    return twitchFailure(error, "Goal lookup");
  }
  const goal = goals.find((g) => g.type === config.goal || (config.goal === "follower" && g.type === "follow"));
  if (!goal) return { ok: true, message: "No goal of that kind is running", outputs: { active: false, current: 0, target: 0, percent: 0, description: "" } };
  return {
    ok: true,
    message: `Goal at ${goal.current_amount} of ${goal.target_amount}`,
    outputs: { active: true, current: goal.current_amount, target: goal.target_amount, percent: percentOf(goal.current_amount, goal.target_amount), description: goal.description },
  };
});

export const topCheererHandler = defineHandler(twitchTopCheerer, async ({ config, ctx, services }) => {
  let board: Awaited<ReturnType<ReturnType<typeof services.twitch>["bits"]["getLeaderboard"]>>;
  try {
    board = await services.twitch(ctx.broadcasterId).bits.getLeaderboard({ period: config.period, count: 3 });
  } catch (error) {
    return twitchFailure(error, "Bits leaderboard");
  }
  const [top, second, third] = board;
  const places = { secondName: second?.user_name ?? "", secondBits: second?.score ?? 0, thirdName: third?.user_name ?? "", thirdBits: third?.score ?? 0 };
  if (!top) return { ok: true, message: "Nobody cheered in that period", outputs: { found: false, name: "", bits: 0, id: "", ...places } };
  return { ok: true, message: `${top.user_name} cheered the most`, outputs: { found: true, name: top.user_name, bits: top.score, id: top.user_id, ...places } };
});

export const latestFollowerHandler = defineHandler(twitchLatestFollower, async ({ ctx, services }) => {
  const followers = services.twitch(ctx.broadcasterId).followers;
  let latest: Awaited<ReturnType<typeof followers.getLatestFollower>>;
  let count: number;
  try {
    [latest, count] = await Promise.all([followers.getLatestFollower(), followers.getFollowerCount()]);
  } catch (error) {
    return twitchFailure(error, "Follower lookup");
  }
  if (!latest) return { ok: true, message: "You have no followers yet", outputs: { found: false, name: "", followers: count, minutesAgo: 0, id: "" } };
  const minutesAgo = Math.max(0, Math.floor((Date.now() - Date.parse(latest.followed_at)) / 60_000)) || 0;
  return { ok: true, message: `${latest.user_name} followed last`, outputs: { found: true, name: latest.user_name, followers: count, minutesAgo, id: latest.user_id } };
});

export const charityNowHandler = defineHandler(twitchCharityNow, async ({ ctx, services }) => {
  let campaign: Awaited<ReturnType<ReturnType<typeof services.twitch>["charity"]["getCampaign"]>>;
  try {
    campaign = await services.twitch(ctx.broadcasterId).charity.getCampaign();
  } catch (error) {
    if (isNotAllowed(error)) throw new StepError("Charity campaigns need Twitch Affiliate or Partner.", false, { cause: error });
    return twitchFailure(error, "Charity lookup");
  }
  if (!campaign) return { ok: true, message: "No charity campaign running", outputs: { active: false, charity: "", raised: 0, target: 0, currency: "", percent: 0, website: "" } };
  const amount = (a: { value: number; decimal_places: number } | null) => (a ? a.value / 10 ** a.decimal_places : 0);
  const raised = amount(campaign.current_amount);
  const target = amount(campaign.target_amount);
  return {
    ok: true,
    message: `Raised ${raised} ${campaign.current_amount.currency} for ${campaign.charity_name}`,
    outputs: { active: true, charity: campaign.charity_name, raised, target, currency: campaign.current_amount.currency, percent: percentOf(raised, target), website: campaign.charity_website },
  };
});
