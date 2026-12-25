import { afterEach, beforeEach, describe, expect, jest, spyOn, test } from "bun:test";
import * as bot from "@/test/fake-bot";
import { linkServer } from "@/test/fill-server";
import { functions, outage, rowsOf, type Row } from "@/test/fake-database";

// Two things that happen to one server at the same moment: the hourly check
// while the bot is added again, or two changes to who may manage it.

const client = await bot.startBot();
const { stopExpectingLinks } = await import("./arrivals");
const { startServerChecks, stopServerChecks } = await import("./server-checks");
const { forgetServer } = await import("../sync-server");

const { gateway, idsIn, inServer, joinServer, OTHER_ID, OWN_SERVER, OWNER_ID, servers } = bot;
const FIRST = "90000000000000002";
const SECOND = "90000000000000003";
const DAY = "2026-01-02T00:00:00.000Z";

const rowOf = (guildId: string): Row => rowsOf("discord_servers").find((row) => row.guild_id === guildId)!;

/** Discord's next answer to a request to `path` waits until the test lets it go. */
function holdAnswer(path: string): { asked: Promise<void>; letGo: () => void } {
  const usual = globalThis.fetch;
  const asked = Promise.withResolvers<void>();
  const held = Promise.withResolvers<void>();
  const slow = async (input: RequestInfo | URL, init?: RequestInit) => {
    if (!String(input).includes(path)) return usual(input, init);
    globalThis.fetch = usual;
    // What Discord answers is how it was when it was asked.
    const response = await usual(input, init);
    asked.resolve();
    await held.promise;
    return response;
  };
  globalThis.fetch = Object.assign(slow, usual);
  return { asked: asked.promise, letGo: held.resolve };
}

/** Lets everything go on that doesn't wait for a timer. */
async function microtasks(): Promise<void> {
  for (let n = 0; n < 500; n++) await Promise.resolve();
}

beforeEach(() => {
  bot.resetBot();
  for (const id of [OWN_SERVER, FIRST, SECOND]) forgetServer(id);
  inServer(OWN_SERVER);
});
afterEach(async () => {
  jest.useRealTimers();
  stopExpectingLinks();
  await stopServerChecks();
});

test("a server that is added again while the check is busy with another one isn't taken for a gone one", async () => {
  linkServer(FIRST);
  inServer(FIRST);
  linkServer(SECOND);
  const slow = holdAnswer(`/guilds/${FIRST}/permissions/`);
  startServerChecks(client);
  await slow.asked;
  joinServer(SECOND);
  slow.letGo();
  await bot.settle();
  expect(rowOf(SECOND).removed_at).toBeNull();
});

describe("a server the bot was removed from, and that somebody just added again", () => {
  const returned = () => {
    functions.link_discord_server = () => {
      rowOf(FIRST).removed_at = null;
      return "linked";
    };
    linkServer(FIRST, { removed_at: DAY });
  };

  test("the check leaves it alone for as long as it can still be linked to another account", async () => {
    returned();
    jest.useFakeTimers();
    joinServer(FIRST);
    jest.advanceTimersByTime(10_000);
    startServerChecks(client);
    jest.useRealTimers();
    await bot.settle();
    expect(rowOf(FIRST).removed_at).toBe(DAY);
  });

  test("also when the bot restarted in between, and it goes back to its owner after that", async () => {
    returned();
    inServer(FIRST);
    client.guilds.cache.get(FIRST)!.joinedTimestamp = Date.now() - 10_000;
    const timers = spyOn(globalThis, "setTimeout");
    startServerChecks(client);
    await bot.settle();
    expect(rowOf(FIRST).removed_at).toBe(DAY);

    const [look] = timers.mock.calls.find(([, ms]) => ms !== undefined && ms > 15_000 && ms <= 20_000) ?? [];
    timers.mockRestore();
    look?.();
    await bot.settle();
    expect(rowOf(FIRST).removed_at).toBeNull();
  });
});

test("a manager who loses the role and gets it straight back keeps the server", async () => {
  linkServer(FIRST);
  inServer(FIRST, { ownerId: OTHER_ID });
  const roles = (list: string[]) => {
    servers.get(FIRST)!.members.set(OWNER_ID, list);
    gateway("GUILD_MEMBER_UPDATE", bot.memberPayload(FIRST, OWNER_ID));
  };
  roles([idsIn(FIRST).managerRole]);
  await bot.settle();

  const slow = holdAnswer(`/guilds/${FIRST}/permissions/`);
  roles([]);
  await slow.asked;
  roles([idsIn(FIRST).managerRole]);
  await bot.settle();
  slow.letGo();
  await bot.settle();
  expect(rowOf(FIRST).access_lost_at).toBeNull();
});

test("a check that failed as a whole is done again within minutes, not after an hour", async () => {
  linkServer(FIRST);
  outage.of = () => true;
  jest.useFakeTimers();
  startServerChecks(client);
  await microtasks();
  outage.of = null;
  jest.advanceTimersByTime(5 * 60_000);
  jest.useRealTimers();
  await bot.settle();
  expect(rowOf(FIRST).removed_at).toBeString();
});
