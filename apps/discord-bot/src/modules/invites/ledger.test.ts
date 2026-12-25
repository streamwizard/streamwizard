import { describe, expect, it } from "bun:test";
import { type DecidedJoin, InviteLedger } from "./ledger";
import type { Link } from "./link-uses";

const T = Date.parse("2027-03-01T18:00:00.000Z");
const link = (code: string, uses = 0, maxUses = 0): Link => ({
  code,
  uses,
  channelId: "300000000000000001",
  inviterDiscordUserId: null,
  maxUses,
  createdAt: null,
  expiresAt: null,
});
const person = (discordUserId: string, at = 0) => ({ discordUserId, joinedAt: new Date(T + at) });
const look = (ledger: InviteLedger, at: number, ...links: Link[]) =>
  ledger.look(new Map(links.map((one) => [one.code, one])), { askedAt: T + at, answeredAt: T + at + 200, tellsLastUse: () => true });
const answers = (joins: { discordUserId: string; code: string | null }[]) => joins.map((one) => [one.discordUserId, one.code]);

describe("InviteLedger", () => {
  it("compares a list with the one before", () => {
    const ledger = new InviteLedger();
    look(ledger, 0, link("bio", 5));
    ledger.join(person("ann"), T + 10_000);
    expect(answers(look(ledger, 11_000, link("bio", 6)).decided)).toEqual([["ann", "bio"]]);
    expect(ledger.waiting).toBe(false);
  });

  it("can't explain who joined before the first list", () => {
    const ledger = new InviteLedger();
    ledger.join(person("ann"), T);
    expect(answers(look(ledger, 5000, link("bio", 6)).decided)).toEqual([["ann", null]]);
  });

  it("doesn't blame the next person for a use that came in around the first list", () => {
    const ledger = new InviteLedger();
    // Ann joined just before the list, and her use wasn't in it yet.
    ledger.join(person("ann"), T + 900);
    expect(answers(look(ledger, 1000, link("bio", 5)).decided)).toEqual([["ann", null]]);
    ledger.join(person("bob"), T + 1900);
    const { decided } = look(ledger, 3000, link("bio", 6), link("panel", 1));
    expect(answers(decided)).toEqual([["bob", null]]);
  });

  it("doesn't take a missing link for used up by somebody whose use can be in the first list already", () => {
    const ledger = new InviteLedger();
    ledger.join(person("ann", 1), T + 900);
    look(ledger, 1000, link("bio", 5), link("few", 0, 2));
    // Only bob came through this one, and then it was deleted with one use left.
    ledger.join(person("bob", 2), T + 2500);
    ledger.linkDeleted("few", T + 3000);
    const { decided, crowd } = look(ledger, 3600, link("bio", 5));
    expect({ answers: answers(decided), crowd }).toEqual({ answers: [["bob", null]], crowd: null });
    // From here on everybody is certain again.
    ledger.linkMade(link("once", 0, 1), T + 5000);
    ledger.join(person("cas", 3), T + 10_000);
    expect(answers(look(ledger, 11_100, link("bio", 5)).decided)).toEqual([["cas", "once"]]);
  });

  it("knows a link that was made and used up between two lists", () => {
    const ledger = new InviteLedger();
    look(ledger, 0);
    ledger.linkMade(link("once", 0, 1), T + 5000);
    ledger.linkDeleted("once", T + 10_000);
    ledger.join(person("ann"), T + 10_100);
    expect(answers(look(ledger, 11_100).decided)).toEqual([["ann", "once"]]);
  });

  it("knows that a link deleted long before somebody joined wasn't theirs", () => {
    const ledger = new InviteLedger();
    look(ledger, 0, link("bio"), link("once", 0, 1));
    ledger.linkDeleted("once", T + 5000);
    ledger.join(person("ann"), T + 60_000);
    expect(answers(look(ledger, 62_000, link("bio")).decided)).toEqual([["ann", null]]);
  });

  it("doesn't give somebody a link that was deleted long before, when Discord tells that before it tells that the link was made", () => {
    const ledger = new InviteLedger();
    look(ledger, 0, link("bio"));
    ledger.linkDeleted("once", T + 5000);
    ledger.linkMade(link("once", 0, 1), T + 5100);
    ledger.join(person("ann"), T + 60_000);
    expect(answers(look(ledger, 61_100, link("bio")).decided)).toEqual([["ann", null]]);
  });

  it("counts a use once when Discord answers with an older list in between", () => {
    const ledger = new InviteLedger();
    look(ledger, 0, link("bio", 5));
    ledger.join(person("ann"), T + 10_000);
    expect(answers(look(ledger, 11_100, link("bio", 6)).decided)).toEqual([["ann", "bio"]]);
    look(ledger, 20_000, link("bio", 5));
    // Bob has no link, and the count is only back to what it was.
    ledger.join(person("bob"), T + 30_000);
    expect(answers(look(ledger, 31_100, link("bio", 6)).decided)).toEqual([["bob", null]]);
  });

  it("gives nobody the old uses of a link that one list left out", () => {
    const ledger = new InviteLedger();
    const bio = { ...link("bio", 2), createdAt: new Date(T - 60_000).toISOString() };
    look(ledger, 0, bio, link("panel"));
    look(ledger, 10_000, link("panel"));
    for (const name of ["ann", "bob"]) ledger.join(person(name), T + 20_000);
    expect(look(ledger, 21_100, bio, link("panel"))).toMatchObject({ decided: [{ code: null }, { code: null }], crowd: null });
  });

  it("doesn't take a link for gone that was made while Discord was answering", () => {
    const ledger = new InviteLedger();
    look(ledger, 0, link("bio"));
    ledger.linkMade(link("once", 0, 1), T + 10_100);
    ledger.join(person("ann"), T + 8000);
    expect(answers(look(ledger, 10_000, link("bio", 1)).decided)).toEqual([["ann", "bio"]]);
    expect([...ledger.known!.keys()]).toEqual(["bio", "once"]);
  });

  it("gives the links that nobody told about", () => {
    const ledger = new InviteLedger();
    look(ledger, 0, link("bio"));
    ledger.linkMade(link("told"), T + 1000);
    const { found } = look(ledger, 5000, link("bio"), link("told"), link("untold"));
    expect(found.map((one) => one.code)).toEqual(["untold"]);
  });

  it("keeps the leave of somebody who is still waiting with their join", () => {
    const ledger = new InviteLedger();
    look(ledger, 0, link("bio"));
    ledger.join(person("ann"), T + 10_000);
    const leftAt = new Date(T + 10_500);
    expect(ledger.leave("ann", leftAt)).toBe(true);
    expect(ledger.leave("ann", leftAt)).toBe(false);
    expect(look(ledger, 11_000, link("bio", 1)).decided).toEqual([{ ...person("ann"), leftAt, code: "bio", sameMoment: 1 }]);
  });

  it("writes down who waits too long, and still counts them in", () => {
    const ledger = new InviteLedger();
    look(ledger, 0, link("bio"));
    ledger.join(person("ann"), T + 10_000);
    expect(answers(ledger.overdue(T + 20_000))).toEqual([["ann", null]]);
    expect(ledger.overdue(T + 20_000)).toEqual([]);
    expect(ledger.leave("ann", new Date(T + 20_500))).toBe(false);
    ledger.join(person("bob"), T + 21_000);
    // Both uses are in here, so bob's is certain although ann is already written down.
    expect(answers(look(ledger, 22_000, link("bio", 2)).decided)).toEqual([["bob", "bio"]]);
  });

  it("gives how many came in through each link together with when they joined", () => {
    const ledger = new InviteLedger();
    look(ledger, 0, link("bio"), link("panel"));
    for (const name of ["ann", "bob", "cas"]) ledger.join(person(name, 10_000 + name.charCodeAt(0)), T + 10_200);
    const { decided, crowd } = look(ledger, 11_300, link("bio", 2), link("panel", 1));
    expect(decided.map((one) => one.code)).toEqual([null, null, null]);
    expect(crowd).toEqual({ joinedAt: decided.map((one) => one.joinedAt), links: new Map([["bio", 2], ["panel", 1]]) });
    // Everybody has their own link here, or none can be told.
    ledger.join(person("dee"), T + 20_000);
    expect(look(ledger, 21_100, link("bio", 3), link("panel", 1)).crowd).toBeNull();
    ledger.join(person("eve"), T + 30_000);
    expect(look(ledger, 31_100, link("bio", 3), link("panel", 1)).crowd).toBeNull();
  });

  it("gives what each link brought in at least when somebody came in without one", () => {
    const ledger = new InviteLedger();
    look(ledger, 0, link("bio"), link("panel"));
    for (const name of ["ann", "bob", "cas", "dee"]) ledger.join(person(name, 10_000 + name.charCodeAt(0)), T + 10_200);
    const { decided, crowd, short } = look(ledger, 11_300, link("bio", 2), link("panel", 1));
    expect(answers(decided)).toEqual(["ann", "bob", "cas", "dee"].map((name) => [name, null]));
    expect(crowd).toEqual({ joinedAt: decided.map((one) => one.joinedAt), links: new Map([["bio", 2], ["panel", 1]]) });
    expect(short).toBe(true);
    // Nobody of these two came through a link we can see.
    for (const name of ["eve", "fay"]) ledger.join(person(name, 30_000), T + 30_000);
    expect(look(ledger, 31_100, link("bio", 2), link("panel", 1))).toMatchObject({ decided: [{ code: null }, { code: null }], crowd: null });
  });

  it("tells how many joined in the same millisecond, whichever look they are in", () => {
    const ledger = new InviteLedger();
    look(ledger, 0, link("bio"));
    ledger.join(person("ann", 7), T + 10_000);
    ledger.join(person("bob", 8), T + 10_000);
    ledger.join(person("cas", 7), T + 10_500);
    const together = (joins: DecidedJoin[]) => joins.map((one) => [one.discordUserId, one.sameMoment]);
    expect(together(ledger.overdue(T + 10_050))).toEqual([["ann", 2], ["bob", 1]]);
    expect(together(ledger.reset())).toEqual([["cas", 2]]);
  });

  it("counts somebody for their link who was written down as unknown before it was clear", () => {
    const ledger = new InviteLedger();
    look(ledger, 0, link("bio"), link("panel"));
    ledger.join(person("ann", 1), T + 10_000);
    ledger.overdue(T + 20_000);
    ledger.join(person("bob", 2), T + 21_000);
    ledger.join(person("cas", 3), T + 21_000);
    const { decided, crowd } = look(ledger, 22_100, link("bio", 2), link("panel", 1));
    expect(answers(decided)).toEqual([["bob", null], ["cas", null]]);
    expect(crowd).toEqual({ joinedAt: [1, 2, 3].map((at) => new Date(T + at)), links: new Map([["bio", 2], ["panel", 1]]) });

    ledger.join(person("dee", 4), T + 40_000);
    ledger.overdue(T + 50_000);
    expect(look(ledger, 52_000, link("bio", 3), link("panel", 1)).crowd).toEqual({ joinedAt: [new Date(T + 4)], links: new Map([["bio", 1]]) });
  });

  it("says when a count can still be behind", () => {
    const ledger = new InviteLedger();
    look(ledger, 0, link("bio"));
    ledger.join(person("ann"), T + 10_000);
    expect(look(ledger, 11_000, link("bio"))).toMatchObject({ decided: [{ discordUserId: "ann", code: null }], short: true });
  });

  it("starts anew after a gap", () => {
    const ledger = new InviteLedger();
    look(ledger, 0, link("bio"));
    ledger.join(person("ann"), T + 10_000);
    expect(answers(ledger.reset())).toEqual([["ann", null]]);
    expect(ledger.known).toBeNull();
    // Whatever was counted in the gap isn't anybody's.
    expect(look(ledger, 20_000, link("bio", 40)).decided).toEqual([]);
  });
});
