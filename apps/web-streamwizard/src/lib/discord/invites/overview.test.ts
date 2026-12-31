import { describe, expect, test } from "bun:test";
import type { DiscordInviteLink, InviteStat } from "@repo/supabase/queries/discord/servers/invites";
import { followedText, hasCrowd, hasInvites, inviteOverview, inviteTitle, stayedPercent } from "./overview";
import { DEFAULT_INVITE_RANGE, INVITE_RANGES, inviteRange, rangeStart } from "./ranges";

const link = (code: string, changed: Partial<DiscordInviteLink> = {}): DiscordInviteLink =>
  ({ code, name: null, source: "discord", channel_id: "5", inviter_discord_user_id: "7", gone_at: null, ...changed }) as DiscordInviteLink;
const stat = (code: string | null, source: string | null, joined: number, still_here: number, in_crowds = 0) =>
  ({ code, source, joined, still_here, in_crowds }) as InviteStat;
const codes = (rows: { code: string | null }[]) => rows.map(({ code }) => code);

describe("inviteOverview", () => {
  test("keeps the order of the counts and adds what we know of each link", () => {
    const { ranked } = inviteOverview([link("small"), link("big", { name: "Instagram", source: "dashboard" })], [stat("big", "dashboard", 9, 6), stat("small", "discord", 2, 2)]);
    expect(codes(ranked)).toEqual(["big", "small"]);
    expect(ranked[0]).toEqual({ code: "big", kind: "ours", name: "Instagram", channelId: "5", inviterId: "7", gone: false, joined: 9, followed: 9, stillHere: 6, extras: null });
  });

  test("a link that is gone stays when it brought people in, and is left out when it didn't", () => {
    const gone = { gone_at: "2026-12-01T00:00:00Z" };
    const overview = inviteOverview([link("used", gone), link("unused", gone)], [stat("used", "discord", 3, 1)]);
    expect(overview.ranked).toMatchObject([{ code: "used", gone: true }]);
    expect([...overview.waiting, ...overview.quiet]).toEqual([]);
  });

  test("joins without a link are apart, and never the best link", () => {
    const { ranked, unknown } = inviteOverview([link("a")], [stat(null, null, 50, 40), stat("a", "discord", 1, 1)]);
    expect(codes(ranked)).toEqual(["a"]);
    expect(unknown).toEqual({ joined: 50, followed: 50, stillHere: 40 });
  });

  test("the links of voice channels are one line, and a forgotten link is gone", () => {
    const { ranked, quiet } = inviteOverview([link("v1", { source: "voice" })], [stat(null, "voice", 4, 4), stat("old", null, 2, 0)]);
    expect(ranked).toMatchObject([
      { code: null, kind: "voice", gone: false, joined: 4 },
      { code: "old", kind: "forgotten", gone: true, joined: 2 },
    ]);
    expect(quiet).toEqual([]);
    expect(ranked.map(inviteTitle)).toEqual(["Voice channel invites", "discord.gg/old"]);
  });

  test("who came in with a crowd counts for the link, and all lines together are all joins", () => {
    const stats = [stat("raid", "discord", 40, 5, 34), stat(null, null, 7, 4), stat("only", "discord", 3, 0, 3), stat("bio", "discord", 2, 1)];
    const { ranked, unknown, quiet } = inviteOverview([link("bio"), link("raid"), link("only")], stats);
    expect(ranked).toMatchObject([
      { code: "raid", joined: 40, followed: 6, stillHere: 5 },
      { code: "only", joined: 3, followed: 0, stillHere: 0 },
      { code: "bio", joined: 2, followed: 2, stillHere: 1 },
    ]);
    expect(ranked.map(hasCrowd)).toEqual([true, true, false]);
    expect(quiet).toEqual([]);
    expect(ranked.reduce((sum, { joined }) => sum + joined, unknown.joined)).toBe(52);
  });

  test("links nobody used yet: the ones with a name in sight, the others apart", () => {
    const overview = inviteOverview([link("made", { source: "dashboard" }), link("named", { name: "TikTok" }), link("plain")], []);
    expect(codes(overview.waiting)).toEqual(["made", "named"]);
    expect(codes(overview.quiet)).toEqual(["plain"]);
  });

  test("a link that gives something is in sight, also when it is gone and nobody used it", () => {
    const links = [link("plain"), link("vip"), link("old", { gone_at: "2026-12-01T00:00:00Z" })];
    const extras = ["vip", "old"].map((code) => ({ code, name: null, isGone: code === "old", roleId: "9", welcomeText: null }));
    const { waiting, quiet } = inviteOverview(links, [], extras);
    expect(waiting).toMatchObject([
      { code: "vip", gone: false, extras: { roleId: "9", welcomeText: null } },
      { code: "old", gone: true },
    ]);
    expect(codes(quiet)).toEqual(["plain"]);
    expect(inviteOverview(links, [stat("vip", "discord", 2, 1)], extras).ranked).toMatchObject([{ code: "vip", extras: { roleId: "9" } }]);
  });

  test("knows when there is nothing to show at all", () => {
    expect(hasInvites(inviteOverview([], []))).toBe(false);
    expect(hasInvites(inviteOverview([link("plain")], []))).toBe(true);
    expect(hasInvites(inviteOverview([], [stat(null, null, 1, 0)]))).toBe(true);
  });
});

test("the share that stayed is 100 only when everybody did, and 0 only when nobody did", () => {
  const share = (followed: number, stillHere: number) => stayedPercent({ followed, stillHere });
  expect([share(0, 0), share(8, 0), share(1000, 1), share(3, 2), share(1000, 999), share(8, 8)]).toEqual([0, 0, 1, 67, 99, 100]);
});

test("says how many stayed only of the people we know it of", () => {
  const text = (followed: number, stillHere: number) => followedText({ followed, stillHere });
  expect(text(34, 30)).toBe("For 34 of them we know if they stayed: 30 are still here.");
  expect(text(1200, 1)).toBe("For 1,200 of them we know if they stayed: 1 is still here.");
  expect(text(0, 0)).toBe("We can't say how many of them are still here.");
});

test("a range counts back from now, and anything else in the address is the default", () => {
  const now = new Date("2026-12-24T12:00:00Z");
  expect(INVITE_RANGES.map((range) => rangeStart(range, now)?.toISOString() ?? null)).toEqual(["2026-12-17T12:00:00.000Z", "2026-11-24T12:00:00.000Z", null]);
  expect(inviteRange("all").key).toBe("all");
  for (const wrong of [undefined, "", "1y", ["7d"]]) expect(inviteRange(wrong)).toBe(DEFAULT_INVITE_RANGE);
});
