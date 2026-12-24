import { afterAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import type { DiscordServer } from "@repo/supabase/queries/discord/servers/servers";
import { keepAdminLog } from "@/lib/admin-log/test-admin-log";

// Staff's off switch for one streamer's server: what is saved, what the bot is
// asked, and what the admin reads when the bot doesn't answer.

const ACTOR = "aaaaaaaa-0000-4000-8000-000000000001";
const OWNER = "bbbbbbbb-0000-4000-8000-000000000002";
const OWN_GUILD = "100000000000000001";
const GUILD = "200000000000000002";

let calls: string[];
let server: Partial<DiscordServer> | null;
let broken: Set<string>;
let admin: boolean;
let bot: Awaited<ReturnType<typeof import("@/lib/discord/bot-bridge").discordBot.leaveServer>>;

async function step(name: string): Promise<void> {
  if (broken.has(name.split(" ")[0]!)) throw new Error(`${name} failed`);
  calls.push(name);
}

const realAssertAdmin = await import("@/lib/auth/assert-admin");
mock.module("@/lib/auth/assert-admin", () => ({
  ...realAssertAdmin,
  assertAdmin: async () => {
    if (!admin) throw new Error("Not authorized");
    return ACTOR;
  },
}));
mock.module("next/cache", () => ({ revalidatePath: () => {} }));
const realSentry = await import("@repo/sentry");
mock.module("@repo/sentry", () => ({ ...realSentry, reportError: () => {} }));
const realAdmin = await import("@repo/supabase/next/admin");
mock.module("@repo/supabase/next/admin", () => ({ ...realAdmin, createAdminClient: () => ({}), supabaseAdmin: {} }));
const { DiscordApi } = await import("@repo/discord-api");
spyOn(await import("@/lib/discord/api"), "requireDiscordContext").mockImplementation(() => ({
  api: new DiscordApi({ botToken: "test", guildId: OWN_GUILD }),
  guildId: OWN_GUILD,
}));

const queries = await import("@repo/supabase/queries/discord/servers/servers");
spyOn(queries, "getServer").mockImplementation(async () => {
  if (broken.has("read")) throw new Error("db down");
  return server as DiscordServer | null;
});
spyOn(queries, "blockServer").mockImplementation((_client, { guildId, blockedBy, reason }) => step(`block ${guildId} by ${blockedBy}: ${reason}`));
spyOn(queries, "unblockServer").mockImplementation((_client, guildId) => step(`unblock ${guildId}`));
spyOn(queries, "markServerRemoved").mockImplementation((_client, guildId) => step(`removed ${guildId}`).then(() => true));
const { discordBot } = await import("@/lib/discord/bot-bridge");
spyOn(discordBot, "leaveServer").mockImplementation(async (guildId) => {
  calls.push(`leave ${guildId}`);
  return bot;
});
spyOn(discordBot, "refreshServer").mockImplementation(async (guildId) => {
  calls.push(`refresh ${guildId}`);
  return bot;
});
const { rows: logRows } = await keepAdminLog();

const { blockServerAction, unblockServerAction } = await import("./servers");
const block = (guildId = GUILD, reason = "spam") => blockServerAction({ guildId, reason });
const SAVED = `block ${GUILD} by ${ACTOR}: spam`;

beforeEach(() => {
  calls = [];
  server = { guild_id: GUILD, user_id: OWNER, removed_at: null };
  broken = new Set();
  admin = true;
  bot = { ok: true, data: { ok: true } };
});
afterAll(() => mock.restore());

describe("blockServerAction", () => {
  test("saves the block first, has the bot leave and logs it for the owner", async () => {
    expect(await block()).toEqual({ error: null, warning: null });
    expect(calls).toEqual([SAVED, `leave ${GUILD}`, `removed ${GUILD}`]);
    expect(logRows).toEqual([
      { actor_user_id: ACTOR, action: "discord.block-server", subject_user_id: OWNER, target: GUILD, result: "done" },
    ]);
  });

  test("a bot that can't be reached is a warning, and the server isn't called left", async () => {
    bot = { ok: false, reason: "unreachable", error: "Couldn't reach the bot. Try again in a minute." };
    const result = await block();
    expect(result).toEqual({ error: null, warning: expect.stringContaining("didn't confirm that it left") });
    expect(calls).toEqual([SAVED, `leave ${GUILD}`]);
  });

  test("a bot that was out already counts as left", async () => {
    bot = { ok: false, reason: "refused", code: "not_in_server", error: "The bot isn't in that server." };
    expect(await block()).toEqual({ error: null, warning: null });
    expect(calls).toContain(`removed ${GUILD}`);
  });

  test.each<[string, Partial<DiscordServer> | null]>([
    ["the bot left", { guild_id: GUILD, user_id: OWNER, removed_at: "2026-12-01T00:00:00Z" }],
    ["nobody has added", null],
  ])("a server %s is only blocked", async (_, row) => {
    server = row;
    expect(await block()).toEqual({ error: null, warning: null });
    expect(calls).toEqual([SAVED]);
  });

  test.each([
    ["our own server", OWN_GUILD, "spam", "our own server"],
    ["an empty reason", GUILD, "   ", "Write down why"],
    ["a reason that is too long", GUILD, "a".repeat(501), "under 500"],
    ["an id that isn't one", "../refresh", "spam", "Discord id"],
  ])("refuses %s", async (_, guildId, reason, error) => {
    expect((await block(guildId, reason)).error).toContain(error);
    expect(calls).toEqual([]);
  });

  test("a block that can't be saved is an error, and the bot stays", async () => {
    broken.add("block");
    expect((await block()).error).toBeString();
    expect(calls).toEqual([]);
    expect(logRows).toEqual([expect.objectContaining({ action: "discord.block-server", result: "failed" })]);
  });

  test("changes nothing when the server can't be read first", async () => {
    broken.add("read");
    expect((await block()).error).toBeString();
    expect(calls).toEqual([]);
  });
});

describe("unblockServerAction", () => {
  test("takes the block off, has the bot look again where it still is, and logs it", async () => {
    expect(await unblockServerAction({ guildId: GUILD })).toEqual({ error: null, warning: null });
    expect(calls).toEqual([`unblock ${GUILD}`, `refresh ${GUILD}`]);
    expect(logRows).toEqual([expect.objectContaining({ action: "discord.unblock-server", subject_user_id: OWNER, target: GUILD, result: "done" })]);
  });

  test("a server whose data is gone is only unblocked", async () => {
    server = null;
    expect(await unblockServerAction({ guildId: GUILD })).toEqual({ error: null, warning: null });
    expect(calls).toEqual([`unblock ${GUILD}`]);
  });

  test("a bot that can't be reached is a warning", async () => {
    bot = { ok: false, reason: "unreachable", error: "Couldn't reach the bot. Try again in a minute." };
    expect(await unblockServerAction({ guildId: GUILD })).toEqual({ error: null, warning: expect.stringContaining("within a few minutes") });
  });
});

test("only admins switch the bot off and on", async () => {
  admin = false;
  expect((await block()).error).toBeString();
  expect((await unblockServerAction({ guildId: GUILD })).error).toBeString();
  expect(calls).toEqual([]);
});
