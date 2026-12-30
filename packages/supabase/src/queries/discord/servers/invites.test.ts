import { describe, expect, it } from "bun:test";
import { createServerTestClient, type TestRow } from "../../../lib/server-test-client";
import {
  getInviteCodeOf,
  getInviteLink,
  getInviteStats,
  type InviteDetails,
  listInviteLinks,
  markInviteLinkGone,
  nameInviteLink,
  recordInviteCrowd,
  recordInviteJoin,
  recordInviteLeave,
  recordMissedLeaves,
  saveInviteLink,
  saveInviteSnapshot,
} from "./invites";

const ASKED = new Date("2027-03-01T12:00:00.000Z");
const BEFORE = "2027-03-01T11:00:00.000Z";
const AFTER = "2027-03-01T12:00:01.000Z";

const invite = (code: string, uses: number): InviteDetails => ({
  code,
  uses,
  channelId: "7",
  inviterDiscordUserId: "5",
  maxUses: 0,
  createdAt: BEFORE,
  expiresAt: null,
});
const link = (code: string, values: TestRow = {}): TestRow => ({
  id: code,
  guild_id: "one",
  code,
  name: null,
  source: "discord",
  last_uses: 1,
  inviter_discord_user_id: "5",
  gone_at: null,
  created_at: BEFORE,
  updated_at: BEFORE,
  ...values,
});
const brief = (rows: TestRow[] | undefined) =>
  rows?.map((row) => `${row.code} ${row.source} ${row.last_uses} ${row.gone_at ? "gone" : "open"}`).sort();

describe("saveInviteSnapshot", () => {
  it("adds, counts and closes links, and keeps a name and a source", async () => {
    const { client, tables } = createServerTestClient({
      discord_invite_links: [
        link("bio", { name: "Bio", source: "dashboard" }),
        link("used-up"),
        link("bio", { id: "x", guild_id: "two" }),
      ],
    });
    await saveInviteSnapshot(client, "one", { invites: [invite("bio", 4), invite("new", 2)], askedAt: ASKED });
    const mine = tables.discord_invite_links?.filter((row) => row.guild_id === "one");
    expect(brief(mine)).toEqual(["bio dashboard 4 open", "new discord 2 open", "used-up discord 1 gone"]);
    expect(mine?.find((row) => row.code === "bio")?.name).toBe("Bio");
    expect(mine?.find((row) => row.code === "new")).toMatchObject({
      channel_id: "7",
      inviter_discord_user_id: "5",
      max_uses: 0,
      invite_created_at: BEFORE,
    });
    expect(mine?.find((row) => row.code === "used-up")?.gone_at).toBe(ASKED.toISOString());
    expect(tables.discord_invite_links?.find((row) => row.guild_id === "two")).toMatchObject({
      last_uses: 1,
      gone_at: null,
    });
  });

  it("opens a link again that turns out to be there", async () => {
    const { client, tables } = createServerTestClient({ discord_invite_links: [link("bio", { gone_at: BEFORE })] });
    await saveInviteSnapshot(client, "one", { invites: [invite("bio", 1)], askedAt: ASKED });
    expect(brief(tables.discord_invite_links)).toEqual(["bio discord 1 open"]);
  });

  it("doesn't close a link that was made after Discord was asked", async () => {
    const { client, tables } = createServerTestClient({ discord_invite_links: [link("new", { updated_at: AFTER })] });
    await saveInviteSnapshot(client, "one", { invites: [], askedAt: ASKED });
    expect(brief(tables.discord_invite_links)).toEqual(["new discord 1 open"]);
  });

  it("doesn't put back who made a link once that was removed", async () => {
    const { client, tables } = createServerTestClient({
      discord_invite_links: [link("bio", { inviter_discord_user_id: null })],
    });
    await saveInviteSnapshot(client, "one", { invites: [invite("bio", 9)], askedAt: ASKED });
    expect(tables.discord_invite_links?.[0]).toMatchObject({ last_uses: 9, inviter_discord_user_id: null });
  });

  it("only closes the server's own address when Discord said it has none", async () => {
    const { client, tables } = createServerTestClient({});
    await saveInviteSnapshot(client, "one", {
      invites: [],
      vanity: { code: "mine", uses: 30 },
      askedAt: new Date(Date.now() + 60_000),
    });
    expect(brief(tables.discord_invite_links)).toEqual(["mine vanity 30 open"]);
    await saveInviteSnapshot(client, "one", { invites: [], askedAt: new Date(Date.now() + 60_000) });
    expect(brief(tables.discord_invite_links)).toEqual(["mine vanity 30 open"]);
    await saveInviteSnapshot(client, "one", { invites: [], vanity: null, askedAt: new Date(Date.now() + 60_000) });
    expect(brief(tables.discord_invite_links)).toEqual(["mine vanity 30 gone"]);
  });
});

describe("one link", () => {
  it("keeps where we made it, whichever save comes first", async () => {
    for (const saves of [
      [{ source: "dashboard", name: "Bio" } as const, undefined],
      [undefined, { source: "dashboard", name: "Bio" } as const],
    ]) {
      const { client, tables } = createServerTestClient({});
      for (const own of saves) await saveInviteLink(client, "one", invite("bio", 0), own);
      expect(tables.discord_invite_links).toHaveLength(1);
      expect(tables.discord_invite_links?.[0]).toMatchObject({ source: "dashboard", name: "Bio" });
    }
  });

  it("can be named and closed, in its own server", async () => {
    const { client, tables } = createServerTestClient({ discord_invite_links: [link("bio")] });
    expect(await nameInviteLink(client, "two", "bio", "Mine")).toBe(false);
    expect(await nameInviteLink(client, "one", "bio", "Bio")).toBe(true);
    await markInviteLinkGone(client, "two", "bio");
    expect(tables.discord_invite_links?.[0]).toMatchObject({ name: "Bio", gone_at: null });
    await markInviteLinkGone(client, "one", "bio", ASKED);
    expect(tables.discord_invite_links?.[0]?.gone_at).toBe(ASKED.toISOString());
  });

  it("stays on the list when it is gone, unless only the open ones are asked for", async () => {
    const { client } = createServerTestClient({
      discord_invite_links: [
        link("old", { gone_at: BEFORE, created_at: "2027-01-01T00:00:00Z" }),
        link("bio"),
        link("other", { guild_id: "two" }),
      ],
    });
    expect((await listInviteLinks(client, "one")).map((row) => row.code)).toEqual(["bio", "old"]);
    expect((await listInviteLinks(client, "one", { onlyOpen: true })).map((row) => row.code)).toEqual(["bio"]);
  });
});

describe("joins", () => {
  const join = { guildId: "one", discordUserId: "5", code: "bio", joinedAt: ASKED };
  const counted = (rows: TestRow[] | undefined) => rows?.map((row) => [row.code, row.discord_user_id, row.left_at]);

  it("counts one with a link and one nobody knows the link of", async () => {
    const { client, tables } = createServerTestClient({});
    expect(await recordInviteJoin(client, join)).toBe(true);
    expect(await recordInviteJoin(client, { ...join, discordUserId: "6", code: null })).toBe(true);
    expect(counted(tables.discord_invite_joins)).toEqual([
      ["bio", "5", null],
      [null, "6", null],
    ]);
  });

  it("counts the same join once", async () => {
    const { client, tables } = createServerTestClient({});
    await recordInviteJoin(client, join);
    expect(await recordInviteJoin(client, { ...join, code: null })).toBe(false);
    expect(counted(tables.discord_invite_joins)).toEqual([["bio", "5", null]]);
  });

  it("counts the same join once, also when they left before it came again", async () => {
    const { client, tables } = createServerTestClient({});
    await recordInviteJoin(client, join);
    await recordInviteLeave(client, "one", "5", new Date(AFTER));
    expect(await recordInviteJoin(client, join)).toBe(false);
    expect(counted(tables.discord_invite_joins)).toEqual([["bio", null, AFTER]]);
    // Somebody else, and somewhere else.
    expect(await recordInviteJoin(client, { ...join, discordUserId: "6", joinedAt: new Date(AFTER) })).toBe(true);
    expect(await recordInviteJoin(client, { ...join, guildId: "two" })).toBe(true);
  });

  it("counts everybody who joined in the same millisecond, also when one of them is gone already", async () => {
    const { client, tables } = createServerTestClient({});
    const two = [{ ...join, sameMoment: 2 }, { ...join, discordUserId: "6", sameMoment: 2 }] as const;
    await recordInviteJoin(client, two[0]);
    await recordInviteLeave(client, "one", "5", new Date(AFTER));
    expect(await recordInviteJoin(client, two[1])).toBe(true);
    for (const again of two) expect(await recordInviteJoin(client, again)).toBe(false);
    expect(counted(tables.discord_invite_joins)).toEqual([
      ["bio", null, AFTER],
      ["bio", "6", null],
    ]);
  });

  it("doesn't take somebody who is back again as gone when their leave comes late", async () => {
    const { client, tables } = createServerTestClient({});
    await recordInviteJoin(client, { ...join, joinedAt: new Date(AFTER) });
    expect(await recordInviteLeave(client, "one", "5", ASKED)).toBe(false);
    expect(counted(tables.discord_invite_joins)).toEqual([["bio", "5", null]]);
  });

  it("sees that somebody left in between when they join again", async () => {
    const { client, tables } = createServerTestClient({});
    await recordInviteJoin(client, join);
    const again = new Date(AFTER);
    expect(await recordInviteJoin(client, { ...join, code: "other", joinedAt: again })).toBe(true);
    expect(counted(tables.discord_invite_joins)).toEqual([
      ["bio", null, AFTER],
      ["other", "5", null],
    ]);
  });

  it("forgets who it was when they leave", async () => {
    const { client, tables } = createServerTestClient({});
    await recordInviteJoin(client, join);
    await recordInviteJoin(client, { ...join, guildId: "two" });
    expect(await recordInviteLeave(client, "one", "5", new Date(AFTER))).toBe(true);
    expect(await recordInviteLeave(client, "one", "5", new Date(AFTER))).toBe(false);
    expect(counted(tables.discord_invite_joins)).toEqual([
      ["bio", null, AFTER],
      ["bio", "5", null],
    ]);
  });

  it("finds who left while the bot was off", async () => {
    const { client, tables } = createServerTestClient({});
    for (const discordUserId of ["5", "6", "7"]) await recordInviteJoin(client, { ...join, discordUserId });
    await recordInviteJoin(client, { ...join, guildId: "two" });
    expect(await recordMissedLeaves(client, "one", ["6", "8"], new Date(AFTER))).toBe(2);
    expect(counted(tables.discord_invite_joins)).toEqual([
      ["bio", null, AFTER],
      ["bio", "6", null],
      ["bio", null, AFTER],
      ["bio", "5", null],
    ]);
    await expect(recordMissedLeaves(client, "one", [], new Date(AFTER))).rejects.toThrow("member list is empty");
    expect(tables.discord_invite_joins?.filter((row) => row.left_at === null)).toHaveLength(2);
  });

  it("doesn't take somebody who joined after the member list was asked for as gone", async () => {
    const { client, tables } = createServerTestClient({});
    await recordInviteJoin(client, { ...join, joinedAt: new Date(AFTER) });
    expect(await recordMissedLeaves(client, "one", ["6"], ASKED)).toBe(0);
    expect(counted(tables.discord_invite_joins)).toEqual([["bio", "5", null]]);
  });
});

describe("recordInviteCrowd", () => {
  const crowd = { joinedAt: [ASKED, new Date(AFTER), ASKED], links: new Map([["bio", 2], ["panel", 1]]) };

  it("tells the database when each of them joined and what each link brought in, and nobody's id", async () => {
    const { client, calls } = createServerTestClient({}, { save_discord_invite_crowd: true });
    expect(await recordInviteCrowd(client, "one", crowd)).toBe(true);
    expect(calls).toEqual([
      {
        name: "save_discord_invite_crowd",
        args: { p_guild_id: "one", p_joined_at: [ASKED.toISOString(), AFTER, ASKED.toISOString()], p_links: { bio: 2, panel: 1 } },
      },
    ]);
  });

  it("says when nothing was saved", async () => {
    const { client } = createServerTestClient({}, { save_discord_invite_crowd: false });
    expect(await recordInviteCrowd(client, "one", crowd)).toBe(false);
  });
});

describe("getInviteStats", () => {
  const stat = (code: string | null, source: string | null, joined: number, stillHere: number, inCrowds = 0) => ({
    code,
    source,
    joined,
    still_here: stillHere,
    in_crowds: inCrowds,
  });

  it("puts the link with the most people on top, then the one most of them stayed with", async () => {
    const rows = [
      stat("few", "discord", 1, 1),
      stat(null, null, 5, 2),
      stat("best", "vanity", 9, 1, 8),
      stat("stayed", "dashboard", 5, 5),
    ];
    const { client } = createServerTestClient({}, { discord_invite_stats: rows });
    expect(await getInviteStats(client, "one")).toEqual([rows[2]!, rows[3]!, rows[1]!, rows[0]!] as never);
  });

  it("asks for the time it is given, or for everything", async () => {
    const { client, calls } = createServerTestClient({}, { discord_invite_stats: [] });
    await getInviteStats(client, "one", ASKED);
    await getInviteStats(client, "one");
    expect(calls.map((call) => call.args)).toEqual([
      { p_guild_id: "one", p_since: ASKED.toISOString() },
      { p_guild_id: "one", p_since: undefined },
    ]);
  });
});

describe("getInviteCodeOf", () => {
  it("knows the link of this join, and tells unknown apart from not saved", async () => {
    const join = (discord_user_id: string | null, code: string | null, values: TestRow = {}) => ({
      guild_id: "one",
      discord_user_id,
      code,
      joined_at: BEFORE,
      left_at: null,
      ...values,
    });
    const { client } = createServerTestClient({
      discord_invite_joins: [join("1", "bio"), join("2", null), join("3", "bio", { left_at: AFTER }), join("4", "bio", { guild_id: "two" }), join("5", "bio", { joined_at: AFTER })],
    });
    const joinedAt = new Date(BEFORE);
    const codes = await Promise.all(["1", "2", "3", "4", "5"].map((discordUserId) => getInviteCodeOf(client, { guildId: "one", discordUserId, joinedAt })));
    expect(codes).toEqual(["bio", null, undefined, undefined, undefined]);
  });
});

describe("getInviteLink", () => {
  it("finds a link in its own server only", async () => {
    const { client } = createServerTestClient({ discord_invite_links: [link("bio", { name: "Instagram" })] });
    expect(await getInviteLink(client, "one", "bio")).toMatchObject({ name: "Instagram" });
    expect(await getInviteLink(client, "two", "bio")).toBeNull();
  });
});
