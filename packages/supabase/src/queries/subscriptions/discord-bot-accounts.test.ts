import { describe, expect, test } from "bun:test";
import { createServerTestClient, type TestRow } from "../../lib/server-test-client";
import { listDiscordBotAccounts } from "./discord-bot-accounts";

const FUTURE = new Date(Date.now() + 86_400_000).toISOString();
const PAST = new Date(Date.now() - 86_400_000).toISOString();

const subscription = (user: string, overrides: TestRow = {}): TestRow => ({
  id: `sub-${user}`,
  user_id: user,
  plan_id: "discord_bot_invite",
  status: "active",
  current_period_end: null,
  grant_note: null,
  created_at: "2027-01-01T00:00:00.000Z",
  plans: { product_id: "discord_bot" },
  ...overrides,
});

const channel = (user: string) => ({
  user_id: user,
  twitch_user_id: `twitch-${user}`,
  twitch_username: `name-${user}`,
  profile_image_url: `https://cdn.test/${user}.png`,
  broadcaster_type: "affiliate",
});

const server = (guildId: string, user: string, removedAt: string | null = null) => ({
  guild_id: guildId,
  user_id: user,
  removed_at: removedAt,
});

describe("listDiscordBotAccounts", () => {
  test("answers the invited accounts with their channel and the servers the bot is in", async () => {
    const { client } = createServerTestClient({
      user_subscriptions: [
        subscription("a", { grant_note: "friend of the show", current_period_end: FUTURE }),
        subscription("b", { created_at: "2027-01-02T00:00:00.000Z" }),
        subscription("c", { plans: { product_id: "cloud_obs" } }),
      ],
      users: [
        { id: "a", name: "Ann" },
        { id: "b", name: "Bob" },
        { id: "c", name: "Cor" },
      ],
      integrations_twitch: [channel("a")],
      discord_servers: [server("1", "a"), server("2", "a"), server("3", "a", PAST), server("4", "c")],
    });

    expect(await listDiscordBotAccounts(client)).toEqual([
      {
        userId: "b",
        name: "Bob",
        twitch: null,
        plan: {
          subscriptionId: "sub-b",
          planId: "discord_bot_invite",
          status: "active",
          counts: true,
          endsAt: null,
          note: null,
          createdAt: "2027-01-02T00:00:00.000Z",
        },
        servers: 0,
      },
      {
        userId: "a",
        name: "Ann",
        twitch: {
          userId: "twitch-a",
          username: "name-a",
          profileImageUrl: "https://cdn.test/a.png",
          broadcasterType: "affiliate",
        },
        plan: {
          subscriptionId: "sub-a",
          planId: "discord_bot_invite",
          status: "active",
          counts: true,
          endsAt: FUTURE,
          note: "friend of the show",
          createdAt: "2027-01-01T00:00:00.000Z",
        },
        servers: 2,
      },
    ]);
  });

  test("keeps an invite that is over, and says it doesn't count", async () => {
    const { client } = createServerTestClient({
      user_subscriptions: [
        subscription("a", { current_period_end: PAST }),
        subscription("b", { status: "canceled" }),
      ],
    });
    const accounts = await listDiscordBotAccounts(client);
    expect(accounts.map((account) => [account.userId, account.plan.counts])).toEqual([
      ["a", false],
      ["b", false],
    ]);
  });

  test("shows somebody with two plans once, with the one that counts", async () => {
    const { client } = createServerTestClient({
      user_subscriptions: [
        subscription("a", { id: "newest", plan_id: "later_plan", status: "canceled", created_at: "2027-03-01T00:00:00.000Z" }),
        subscription("a", { id: "counts" }),
        subscription("a", { id: "oldest", plan_id: "old_plan", status: "canceled", created_at: "2026-03-01T00:00:00.000Z" }),
      ],
    });
    const accounts = await listDiscordBotAccounts(client);
    expect(accounts.map((account) => account.plan.subscriptionId)).toEqual(["counts"]);
  });
});
