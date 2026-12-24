import { describe, expect, test } from "bun:test";
import type { APIGuildMember } from "discord.js";
import { RoleHolders } from "./role-holders";

const VIP = "500";
const MOD = "600";
const member = (id: string, ...roles: string[]) => ({ user: { id }, roles }) as unknown as APIGuildMember;

/** A member list that comes in when the test says so. */
function list() {
  const pages: { give: (page: APIGuildMember[]) => void; end: () => void; fail: (error: Error) => void }[] = [];
  async function* read(): AsyncGenerator<APIGuildMember[]> {
    for (;;) {
      const page = await new Promise<APIGuildMember[] | null>((resolve, reject) => pages.push({ give: resolve, end: () => resolve(null), fail: reject }));
      if (!page) return;
      yield page;
    }
  }
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
  const next = async (act: (page: (typeof pages)[number]) => void) => {
    await settle();
    act(pages.shift()!);
    await settle();
  };
  return { read: read(), page: (...members: APIGuildMember[]) => next((p) => p.give(members)), end: () => next((p) => p.end()), fail: (error: Error) => next((p) => p.fail(error)), asked: () => pages.length };
}

async function watching(...members: APIGuildMember[]): Promise<RoleHolders> {
  const holders = new RoleHolders();
  await holders.fill(holders.watch(new Set([VIP])), (async function* () { yield members; })());
  return holders;
}

describe("a server whose list was read", () => {
  test("tells who got and who lost a role, once", async () => {
    const holders = await watching(member("1", VIP), member("2"));
    expect(holders.update("2", [VIP, MOD])).toEqual([{ roleId: VIP, change: "gained" }]);
    expect(holders.update("2", [VIP])).toEqual([]);
    expect(holders.update("1", [])).toEqual([{ roleId: VIP, change: "lost" }]);
    expect(holders.update("1", [])).toEqual([]);
  });

  test("somebody who had the role all along and gets a nickname didn't get it", async () => {
    const holders = await watching(member("1", VIP));
    expect(holders.update("1", [VIP])).toEqual([]);
  });

  test("who leaves and comes back has what they come back with", async () => {
    const holders = await watching(member("1", VIP));
    holders.set("1", []);
    holders.set("1", []);
    expect(holders.update("1", [VIP])).toEqual([{ roleId: VIP, change: "gained" }]);
  });
});

describe("while the list is being read", () => {
  test("only somebody who was on a page, or whose roles an event told, counts", async () => {
    const holders = new RoleHolders();
    const { read, page, end } = list();
    const done = holders.fill(holders.watch(new Set([VIP])), read);
    await page(member("10"), member("11", VIP));
    expect(holders.update("10", [VIP])).toEqual([{ roleId: VIP, change: "gained" }]);
    expect(holders.update("11", [])).toEqual([{ roleId: VIP, change: "lost" }]);
    // Not known yet: they may have had it for a year.
    expect(holders.update("20", [VIP])).toEqual([]);
    expect(holders.update("20", [])).toEqual([{ roleId: VIP, change: "lost" }]);
    // The page is from before that.
    await page(member("20", VIP), member("21"));
    expect(holders.update("20", [])).toEqual([]);
    await end();
    await done;
    expect(holders.update("30", [VIP])).toEqual([{ roleId: VIP, change: "gained" }]);
  });

  test("somebody who left isn't put back by an older page", async () => {
    const holders = new RoleHolders();
    const { read, page, end } = list();
    const done = holders.fill(holders.watch(new Set([VIP])), read);
    holders.set("20", []);
    await page(member("20", VIP));
    await end();
    await done;
    expect(holders.update("20", [VIP])).toEqual([{ roleId: VIP, change: "gained" }]);
  });

  test("a second role doesn't make the bot forget the first", async () => {
    const holders = await watching(member("1", VIP, MOD));
    expect(holders.watch(new Set([VIP, MOD]))).toEqual([MOD]);
    expect(holders.update("1", [])).toEqual([{ roleId: VIP, change: "lost" }]);
  });

  test("a list that can't be read is given up, and read anew the next time", async () => {
    const holders = new RoleHolders();
    const { read, page, fail } = list();
    const done = holders.fill(holders.watch(new Set([VIP])), read);
    // Handled here, before it is awaited.
    const outcome = done.catch((error: Error) => error.message);
    await page(member("1"));
    await fail(new Error("no answer"));
    expect(await outcome).toBe("no answer");
    expect(holders.update("1", [VIP])).toEqual([]);
    expect(holders.watch(new Set([VIP]))).toEqual([VIP]);
  });

  test("stops when nobody needs it any more", async () => {
    const holders = new RoleHolders();
    const { read, page, asked } = list();
    const done = holders.fill(holders.watch(new Set([VIP])), read);
    await page(member("1"));
    holders.watch(new Set());
    await page(member("2"));
    await done;
    expect(asked()).toBe(0);
  });
});
