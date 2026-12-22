import { describe, expect, test } from "bun:test";
import { pickStreamEventData } from "./event-data-allowlist";

const broadcaster = { broadcaster_user_id: "1", broadcaster_user_login: "streamer", broadcaster_user_name: "Streamer" };

describe("pickStreamEventData", () => {
  test("keeps the viewer and the fields readers use, drops the broadcaster duplicates", () => {
    const data = pickStreamEventData("channel.subscription.message", {
      ...broadcaster,
      user_id: "42",
      user_login: "viewer",
      user_name: "Viewer",
      tier: "1000",
      cumulative_months: 14,
      streak_months: 3,
      duration_months: 1,
      message: { text: "fourteen months!", emotes: [{ begin: 0, end: 3, id: "25" }] },
    });
    expect(data).toEqual({
      user_id: "42",
      user_login: "viewer",
      user_name: "Viewer",
      tier: "1000",
      cumulative_months: 14,
      message: { text: "fourteen months!" },
    });
  });

  test("keeps only title and cost of a redeemed reward", () => {
    const data = pickStreamEventData("channel.channel_points_custom_reward_redemption.add", {
      ...broadcaster,
      id: "r1",
      user_id: "42",
      user_login: "viewer",
      user_name: "Viewer",
      user_input: "play the song",
      status: "unfulfilled",
      reward: { id: "rw", title: "Hydrate", cost: 500, prompt: "Drink water" },
      redeemed_at: "2026-12-16T20:00:00Z",
    });
    expect(data).toEqual({
      user_id: "42",
      user_login: "viewer",
      user_name: "Viewer",
      user_input: "play the song",
      redeemed_at: "2026-12-16T20:00:00Z",
      reward: { title: "Hydrate", cost: 500 },
    });
  });

  test("drops hype train contributors", () => {
    const data = pickStreamEventData("channel.hype_train.progress", {
      ...broadcaster,
      id: "ht",
      level: 2,
      total: 700,
      progress: 200,
      goal: 1000,
      top_contributions: [{ user_id: "42", user_login: "viewer", user_name: "Viewer", type: "bits", total: 500 }],
      last_contribution: { user_id: "42", user_login: "viewer", user_name: "Viewer", type: "bits", total: 50 },
    });
    expect(data).toEqual({ id: "ht", level: 2, total: 700 });
  });

  test("drops the moderator on a ban", () => {
    const data = pickStreamEventData("channel.ban", {
      ...broadcaster,
      user_id: "42",
      user_login: "viewer",
      user_name: "Viewer",
      moderator_user_id: "7",
      moderator_user_login: "mod",
      moderator_user_name: "Mod",
      reason: "spam",
      banned_at: "2026-12-16T20:00:00Z",
      ends_at: null,
      is_permanent: true,
    });
    expect(data).toEqual({ user_id: "42", user_name: "Viewer", reason: "spam", ends_at: null, is_permanent: true });
  });

  test("keeps each poll choice's title and votes only", () => {
    const data = pickStreamEventData("channel.poll.end", {
      ...broadcaster,
      title: "Next game?",
      status: "completed",
      choices: [
        { id: "a", title: "Chess", votes: 10, channel_points_votes: 2, bits_votes: 0 },
        { id: "b", title: "Golf", votes: 3, channel_points_votes: 0, bits_votes: 0 },
      ],
    });
    expect(data).toEqual({
      title: "Next game?",
      status: "completed",
      choices: [
        { title: "Chess", votes: 10 },
        { title: "Golf", votes: 3 },
      ],
    });
  });

  test("stores only the type for chat clears", () => {
    expect(pickStreamEventData("channel.chat.clear", { ...broadcaster })).toEqual({});
    expect(
      pickStreamEventData("channel.chat.clear_user_messages", { ...broadcaster, target_user_id: "42", target_user_login: "viewer", target_user_name: "Viewer" }),
    ).toEqual({});
  });

  test("stores nothing for types no reader uses", () => {
    for (const type of [
      "channel.chat.message",
      "channel.chat.message_delete",
      "channel.prediction.begin",
      "channel.prediction.end",
      "channel.goal.progress",
      "channel.vip.add",
      "channel.channel_points_custom_reward.add",
      "channel.channel_points_custom_reward.update",
      "channel.channel_points_custom_reward.remove",
      "channel.channel_points_custom_reward_redemption.update",
      "not.a.type",
    ]) {
      expect(pickStreamEventData(type, { ...broadcaster, user_id: "42" })).toBeNull();
    }
  });

  test("a stored type with a missing or odd payload stores an empty object", () => {
    expect(pickStreamEventData("channel.follow", null)).toEqual({});
    expect(pickStreamEventData("channel.follow", "oops")).toEqual({});
    expect(pickStreamEventData("channel.subscription.message", { message: "plain string" })).toEqual({});
  });
});
