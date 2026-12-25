import { afterAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import * as problems from "@repo/supabase/queries/discord/servers/problems";
import * as rules from "@repo/supabase/queries/discord/servers/role-rules";
import * as viewers from "@repo/supabase/queries/discord/servers/viewers";
import * as identity from "@repo/supabase/queries/users/identity";
import * as users from "@repo/supabase/queries/users/user";
import type { AuthContext } from "@/lib/auth";
import { env } from "@/lib/env";
import type { ActiveServer } from "@/server/discord/servers/page";
import { loadRolesPage, viewerLinkUrl } from "./load";
import * as rewards from "./rewards";

const GUILD = "500000000000000021";
const list = spyOn(rules, "listRoleRules");
const listProblems = spyOn(problems, "listProblems");
const count = spyOn(viewers, "countServerViewers");
const getLink = spyOn(users, "getTwitchLinkByUserId");
const getIdentity = spyOn(identity, "getUserIdentity");
const getRewards = spyOn(rewards, "loadChannelRewards");
const spies = [list, listProblems, count, getLink, getIdentity, getRewards];
afterAll(() => {
  for (const spy of spies) spy.mockRestore();
});

const access = (settings: object = {}) =>
  ({ status: "active", server: { guild_id: GUILD }, settings: { twitch_roles_enabled: true, ...settings }, limits: { max_reward_roles: 2 } }) as unknown as ActiveServer;
const me = { user: { id: "user-1" }, supabase: {}, broadcasterId: "77" } as unknown as AuthContext;
const load = (settings?: object) => loadRolesPage(access(settings), me);
const problem = (subject_id: string, code: string, detail: string, feature = "twitch_roles") => ({ guild_id: GUILD, feature, code, subject_id, detail });

beforeEach(() => {
  for (const spy of spies) spy.mockReset();
  list.mockResolvedValue([
    { id: "subs", kind: "subscriber", sub_tier: null, role_id: "41", reward_id: null, grant_days: null },
    { id: "tier", kind: "subscriber", sub_tier: "3000", role_id: "42", reward_id: null, grant_days: null },
    { id: "reward", kind: "reward", sub_tier: null, role_id: "43", reward_id: "r1", reward_title: "Hydrate", grant_days: 30 },
  ] as never);
  listProblems.mockResolvedValue([]);
  count.mockResolvedValue(12);
  getLink.mockResolvedValue({ twitch_scopes: ["channel:read:subscriptions", "moderation:read"] } as never);
  getIdentity.mockResolvedValue({ discord: { username: "koala" } } as never);
  getRewards.mockResolvedValue({ status: "ready", rewards: [] });
});

describe("loadRolesPage", () => {
  test("puts each rule in its own row, and a tier is not all subs", async () => {
    const { twitchRoles, rewardRoles, rewardUsage, connected, streamer } = await load();
    expect(Object.entries(twitchRoles).flatMap(([slot, { roleId }]) => (roleId ? [[slot, roleId]] : []))).toEqual([
      ["subscriber", "41"],
      ["tier_3", "42"],
    ]);
    expect(rewardRoles).toEqual([{ ruleId: "reward", rewardId: "r1", rewardTitle: "Hydrate", roleId: "43", days: 30, problems: [] }]);
    expect(rewardUsage).toEqual({ used: 1, allowed: 2 });
    expect([connected, streamer]).toEqual([12, { name: "koala" }]);
  });

  test("knows what Twitch still needs a yes for", async () => {
    expect((await load()).needsTwitch).toEqual(["follower", "vip"]);
    getLink.mockResolvedValue({ twitch_scopes: ["moderator:read:followers", "channel:read:subscriptions", "channel:manage:vips", "channel:manage:moderators"] } as never);
    expect((await load()).needsTwitch).toEqual([]);
    getLink.mockResolvedValue({ twitch_scopes: null } as never);
    expect((await load()).needsTwitch).toEqual(["vip", "moderator"]);
  });

  test("a problem stands next to what it is about", async () => {
    listProblems.mockResolvedValue([
      problem("subs", "not_affiliate", "Only for Affiliates."),
      problem("43", "role_too_high", "Above the bot's role."),
      problem("", "bot_cannot_manage_roles", "No Manage Roles."),
      problem("99", "role_managed", "Belongs to an app."),
      problem("", "no_discord_account", "No Discord account.", "live_role"),
    ] as never);
    const page = await load();
    expect(page.twitchRoles.subscriber.problems).toEqual(["Only for Affiliates."]);
    expect(page.twitchRoles.tier_3.problems).toEqual([]);
    expect(page.rewardRoles[0]!.problems).toEqual(["Above the bot's role."]);
    expect(page.problems.twitch).toEqual(["No Manage Roles.", "A role the bot gave, which isn't on this page: Belongs to an app."]);
    expect(page.problems.live).toEqual(["No Discord account."]);
  });

  test("doesn't repeat what the page says itself, with a button or a picker beside it", async () => {
    listProblems.mockResolvedValue([problem("subs", "role_gone", "Deleted."), problem("subs", "twitch_permission_missing", "May not read.")] as never);
    const page = await load();
    expect(page.twitchRoles.subscriber.problems).toEqual([]);
    expect(page.problems.twitch).toEqual([]);
  });

  test("on without any role says that nobody gets one", async () => {
    list.mockResolvedValue([]);
    expect((await load()).problems.twitch).toEqual([expect.stringContaining("no role is picked yet")]);
    expect((await load({ twitch_roles_enabled: false })).problems.twitch).toEqual([]);
  });

  test("a connected Discord account without a name isn't called no account", async () => {
    getIdentity.mockResolvedValue({ discord: { username: null } } as never);
    expect((await load()).streamer).toEqual({ name: null });
    getIdentity.mockResolvedValue({ discord: null } as never);
    expect((await load()).streamer).toBeNull();
  });

  test("the page doesn't wait for Twitch", async () => {
    getRewards.mockReturnValue(new Promise(() => {}));
    expect((await load()).connected).toBe(12);
  });
});

test("the link for viewers says nothing about the server", () => {
  Object.assign(env, { NEXT_PUBLIC_BASE_URL: "https://streamwizard.test" });
  expect(viewerLinkUrl()).toBe("https://streamwizard.test/discord/link");
});
