import { afterEach, beforeEach, describe, expect, setSystemTime, test } from "bun:test";
import * as bot from "@/test/fake-bot";
import { fillServer, linkServer } from "@/test/fill-server";
import { outage, reads, rowsOf } from "@/test/fake-database";

const { env } = await import("@/lib/env");
const { dropServerAccess, getServerAccess, isOwnServer, mayFinish, mayStart, readServerAccess } = await import("./access");

const STREAMER = "90000000000000002";
const NOBODY = "90000000000000003";
const NOW = new Date("2026-03-01T12:00:00Z");

beforeEach(() => {
  bot.resetBot();
  setSystemTime(NOW);
  for (const id of [STREAMER, NOBODY]) dropServerAccess(id);
});
afterEach(() => {
  setSystemTime();
  env.DISCORD_GUILD_ID = bot.OWN_SERVER;
});

const kindOf = async (guildId: string): Promise<string> => (await getServerAccess(guildId)).kind;

test("our own server is known without asking the database", async () => {
  outage.of = () => true;
  expect(await kindOf(bot.OWN_SERVER)).toBe("own");
  expect(reads).toEqual([]);
});

test.each<[string, object, string]>([
  ["active with a plan", {}, "active"],
  ["ended without one", { has_plan: false }, "ended"],
  ["ended when whoever added the bot lost access", { access_lost_at: "2026-02-01T00:00:00Z" }, "ended"],
  ["nobody's after the bot was removed", { removed_at: "2026-02-01T00:00:00Z" }, "none"],
])("a streamer's server is %s", async (_what, patch, kind) => {
  linkServer(STREAMER, { ...patch });
  expect(await kindOf(STREAMER)).toBe(kind);
});

test("a server without a row is nobody's", async () => {
  expect(await kindOf(NOBODY)).toBe("none");
});

describe("what may start and finish", () => {
  test("an active server: what is switched on", async () => {
    linkServer(STREAMER, {}, { voice_enabled: false });
    fillServer(STREAMER);
    const access = await getServerAccess(STREAMER);
    expect([mayStart(access, "alerts"), mayStart(access, "tickets"), mayStart(access, "voice"), mayFinish(access)]).toEqual([true, true, false, true]);
  });

  test("an ended server starts nothing, whatever is on, and finishes what runs", async () => {
    linkServer(STREAMER, { has_plan: false });
    fillServer(STREAMER);
    const access = await getServerAccess(STREAMER);
    expect([mayStart(access, "alerts"), mayStart(access, "tickets"), mayFinish(access)]).toEqual([false, false, true]);
  });

  test("our own server has tickets and voice, and none of the streamers' extras", () => {
    const own = { kind: "own" } as const;
    expect([mayStart(own, "tickets"), mayStart(own, "voice"), mayStart(own, "alerts"), mayStart(own, "welcome")]).toEqual([true, true, false, false]);
  });

  test("nobody's server, or no answer: nothing", () => {
    for (const access of [{ kind: "none" } as const, null]) expect([mayStart(access, "tickets"), mayFinish(access)]).toEqual([false, false]);
  });
});

describe("remembering", () => {
  test("an answer counts for a minute", async () => {
    linkServer(STREAMER);
    await getServerAccess(STREAMER);
    rowsOf("discord_servers")[0]!.has_plan = false;
    setSystemTime(new Date(NOW.getTime() + 59_000));
    expect(await kindOf(STREAMER)).toBe("active");
    setSystemTime(new Date(NOW.getTime() + 61_000));
    expect(await kindOf(STREAMER)).toBe("ended");
  });

  test("or until something is saved", async () => {
    linkServer(STREAMER);
    await getServerAccess(STREAMER);
    rowsOf("discord_servers")[0]!.has_plan = false;
    dropServerAccess(STREAMER);
    expect(await kindOf(STREAMER)).toBe("ended");
  });

  test("a database that doesn't answer isn't a no, and isn't remembered", async () => {
    linkServer(STREAMER);
    outage.of = (name) => name === "discord_servers";
    await expect(getServerAccess(STREAMER)).rejects.toBeTruthy();
    expect(await readServerAccess(STREAMER)).toBeNull();
    expect(await readServerAccess(STREAMER)).toBeNull();
    expect(bot.reported).toHaveLength(1);
    outage.of = null;
    expect(await kindOf(STREAMER)).toBe("active");
  });
});

describe("on a developer's computer, without DISCORD_GUILD_ID", () => {
  beforeEach(() => {
    delete env.DISCORD_GUILD_ID;
  });

  test("a server no streamer added is our own", async () => {
    expect(await kindOf(NOBODY)).toBe("own");
    expect(await isOwnServer(NOBODY)).toBe(true);
  });

  test("a streamer's server stays a streamer's, also after the bot was removed", async () => {
    linkServer(STREAMER);
    expect(await isOwnServer(STREAMER)).toBe(false);
    dropServerAccess(STREAMER);
    rowsOf("discord_servers")[0]!.removed_at = "2026-02-01T00:00:00Z";
    expect(await kindOf(STREAMER)).toBe("none");
  });
});
