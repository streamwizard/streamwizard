import { expect, test } from "bun:test";
import type { DiscordServerProblem } from "@repo/supabase/queries/discord/servers/problems";
import type { DiscordServerBlock, ListedDiscordServer } from "@repo/supabase/queries/discord/servers/servers";
import type { UserIdentity } from "@repo/supabase/queries/users/identity";
import { toStreamerServers } from "./streamer-servers";

const listed = (
  guildId: string,
  state: ListedDiscordServer["state"],
  overrides: Partial<ListedDiscordServer["server"]> = {},
): ListedDiscordServer => ({
  state,
  server: {
    guild_id: guildId,
    user_id: "ann",
    name: `Server ${guildId}`,
    icon_hash: null,
    added_by_discord_user_id: "9",
    added_at: "2026-12-01T00:00:00Z",
    access_lost_at: null,
    ended_at: state === "ended" ? "2026-12-10T00:00:00Z" : null,
    removed_at: state === "removed" ? "2026-12-12T00:00:00Z" : null,
    created_at: "2026-12-01T00:00:00Z",
    updated_at: "2026-12-01T00:00:00Z",
    ...overrides,
  },
});
const block = (guildId: string, blockedBy: string | null = "staff"): DiscordServerBlock => ({
  guild_id: guildId,
  blocked_by: blockedBy,
  reason: "spam",
  created_at: "2026-12-11T00:00:00Z",
});
const person = (userId: string): [string, UserIdentity] => [
  userId,
  { userId, name: `${userId} name`, email: null, avatarUrl: null, twitch: null, discord: null },
];

const read = (facts: Partial<Parameters<typeof toStreamerServers>[0]>) =>
  toStreamerServers({
    listed: [],
    blocks: [],
    people: new Map([person("ann"), person("ben"), person("staff")]),
    banned: new Set(),
    invited: new Set(["ann"]),
    problems: [],
    ...facts,
  });

test("an ended server says why, and a lost access comes before the owner's own state", () => {
  const servers = read({
    listed: [
      listed("1", "ended", { access_lost_at: "2026-12-09T00:00:00Z", user_id: "ben" }),
      listed("2", "ended", { user_id: "ben" }),
      listed("3", "ended", { user_id: "cas" }),
      listed("4", "ended"),
      listed("5", "active"),
    ],
    banned: new Set(["ben"]),
  });
  expect(servers.map(({ guildId, state, endReason }) => [guildId, state, endReason])).toEqual([
    ["5", "active", null],
    // Nothing explains it any more: it changed between two reads.
    ["4", "ended", null],
    ["3", "ended", "no_invite"],
    ["2", "ended", "owner_banned"],
    ["1", "ended", "access_lost"],
  ]);
});

test("a block wins over every other state, and says whether the bot is still in the server", () => {
  const servers = read({ listed: [listed("1", "ended"), listed("2", "removed")], blocks: [block("1"), block("2", null)] });
  expect(servers).toEqual([
    expect.objectContaining({ guildId: "2", state: "off", endReason: null, botIsIn: false, block: { reason: "spam", at: "2026-12-11T00:00:00Z", by: null } }),
    expect.objectContaining({ guildId: "1", state: "off", endReason: null, botIsIn: true, block: { reason: "spam", at: "2026-12-11T00:00:00Z", by: "staff name" } }),
  ]);
});

test("a blocked server without a row is listed too, once", () => {
  const servers = read({ listed: [listed("1", "active")], blocks: [block("1"), block("7")] });
  expect(servers.map(({ guildId, name, owner, state }) => [guildId, name, owner?.name ?? null, state])).toEqual([
    ["1", "Server 1", "ann name", "off"],
    ["7", null, null, "off"],
  ]);
});

test("each server keeps its own problems", () => {
  const problem = (guildId: string, code: string): DiscordServerProblem => ({
    guild_id: guildId,
    feature: "alerts",
    code,
    subject_id: "",
    detail: null,
    first_seen_at: "2026-12-05T00:00:00Z",
    last_seen_at: "2026-12-06T00:00:00Z",
  });
  const servers = read({
    listed: [listed("1", "active"), listed("2", "active")],
    problems: [problem("1", "missing_permission"), problem("2", "channel_gone"), problem("1", "channel_gone")],
  });
  expect(servers.map(({ guildId, problems }) => [guildId, problems.map(({ code }) => code)])).toEqual([
    ["2", ["channel_gone"]],
    ["1", ["missing_permission", "channel_gone"]],
  ]);
});
