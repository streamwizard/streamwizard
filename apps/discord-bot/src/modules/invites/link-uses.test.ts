import { describe, expect, it } from "bun:test";
import { type Link, usesBetween } from "./link-uses";

const NOW = Date.parse("2027-03-01T18:00:00.000Z");
const link = (code: string, uses: number, extra: Partial<Link> = {}): Link => ({
  code,
  uses,
  channelId: "300000000000000001",
  inviterDiscordUserId: null,
  maxUses: 0,
  createdAt: null,
  expiresAt: null,
  ...extra,
});
const list = (...links: Link[]) => new Map(links.map((one) => [one.code, one]));
const between = (before: Link[], after: Link[], tellsLastUse = true) => {
  const { seen, usedUp } = usesBetween(list(...before), list(...after), { listedAt: NOW - 2000, answeredAt: NOW, tellsLastUse: () => tellsLastUse });
  return { seen: Object.fromEntries(seen), usedUp: Object.fromEntries(usedUp) };
};

describe("usesBetween", () => {
  it("counts what went up, and only that", () => {
    expect(between([link("bio", 4), link("panel", 9)], [link("bio", 6), link("panel", 9)])).toEqual({ seen: { bio: 2 }, usedUp: {} });
  });

  it("counts every use of a link that is new", () => {
    expect(between([], [link("fresh", 3)])).toEqual({ seen: { fresh: 3 }, usedUp: {} });
  });

  it("doesn't count the old uses of a link that the list before left out", () => {
    const made = (ago: number) => ({ createdAt: new Date(NOW - ago).toISOString() });
    expect(between([], [link("old", 3, made(60_000))]).seen).toEqual({});
    // Made after that list, or just before it: Discord can be a bit behind.
    expect(between([], [link("new", 3, made(1000)), link("late", 1, made(3000))]).seen).toEqual({ new: 3, late: 1 });
  });

  it("starts from the count of the server's own address instead of counting all of it", () => {
    expect(between([], [link("ourserver", 812, { vanity: true })]).seen).toEqual({});
    const before = link("ourserver", 812, { vanity: true });
    expect(between([before], [{ ...before, uses: 813 }]).seen).toEqual({ ourserver: 1 });
  });

  it("takes a limited link that is gone for used up, with the uses it had left", () => {
    expect(between([link("once", 0, { maxUses: 1 }), link("ten", 7, { maxUses: 10 })], [])).toEqual({
      seen: {},
      usedUp: { once: 1, ten: 3 },
    });
  });

  it("says nothing about a link that is gone for another reason", () => {
    const ended = new Date(NOW - 1000).toISOString();
    const later = new Date(NOW + 60_000).toISOString();
    expect(between([link("forever", 3)], []).usedUp).toEqual({});
    expect(between([link("ended", 0, { maxUses: 1, expiresAt: ended })], []).usedUp).toEqual({});
    expect(between([link("running", 0, { maxUses: 1, expiresAt: later })], []).usedUp).toEqual({ running: 1 });
    expect(between([link("noChannel", 0, { maxUses: 1, channelId: null })], []).usedUp).toEqual({});
    expect(between([link("unwatched", 0, { maxUses: 1 })], [], false).usedUp).toEqual({});
  });
});
