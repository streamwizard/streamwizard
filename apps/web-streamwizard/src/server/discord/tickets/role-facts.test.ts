import { afterAll, beforeEach, expect, spyOn, test } from "bun:test";
import { DiscordPermission } from "@repo/discord-api/permissions";
import * as sentry from "@repo/sentry";
import { env } from "@/lib/env";
import { fakeDiscord } from "../../../../test/fake-discord";
import { loadRoleFacts } from "./role-facts";

const BOT = "500000000000000001";
Object.assign(env, { DISCORD_CLIENT_ID: BOT, DISCORD_BOT_TOKEN: "bot-token" });
process.env.DISCORD_BOT_TOKEN ??= "bot-token";
const discord = fakeDiscord();
const report = spyOn(sentry, "reportError").mockReturnValue(undefined);
afterAll(() => {
  discord.restore();
  report.mockRestore();
});
beforeEach(() => void report.mockClear());

const MODS = "500000000000000041";
/** One server per test: an answer is remembered. */
const counts = (guildId: string) => `GET /guilds/${guildId}/roles/member-counts`;
const permissions = (guildId: string) => `GET /guilds/${guildId}/permissions/member/${BOT}`;
const may = (permission: bigint) => () => Response.json({ permissions: permission.toString() });

test("asks Discord once with the bot's own account, and remembers the answer", async () => {
  const guildId = "500000000000000051";
  discord.answer({ [counts(guildId)]: () => Response.json({ [MODS]: 3 }), [permissions(guildId)]: may(DiscordPermission.MentionEveryone) });
  for (let i = 0; i < 2; i++) expect(await loadRoleFacts(guildId)).toEqual({ members: { [MODS]: 3 }, pingsEveryRole: true });
  expect(discord.asked().sort()).toEqual([permissions(guildId), counts(guildId)].sort());
  expect(discord.calls.map(({ authorization }) => authorization)).toEqual(["Bot bot-token", "Bot bot-token"]);
});

test("a bot that may only write can't ping every role", async () => {
  const guildId = "500000000000000055";
  discord.answer({ [counts(guildId)]: () => Response.json({}), [permissions(guildId)]: may(DiscordPermission.SendMessages) });
  expect(await loadRoleFacts(guildId)).toEqual({ members: {}, pingsEveryRole: false });
});

test("no answer is no count and no permission, never a count of nobody or a bot that may nothing", async () => {
  const [busy, gone, odd] = ["500000000000000052", "500000000000000053", "500000000000000054"] as const;
  discord.answer({
    [counts(busy)]: () => new Response("busy", { status: 503 }),
    [permissions(busy)]: may(DiscordPermission.MentionEveryone),
    [counts(gone)]: () => new Error("gone"),
    [permissions(gone)]: () => new Response("", { status: 503 }),
    [counts(odd)]: () => Response.json([]),
    [permissions(odd)]: may(DiscordPermission.SendMessages),
  });
  expect(await loadRoleFacts(busy)).toEqual({ members: null, pingsEveryRole: true });
  expect(await loadRoleFacts(gone)).toEqual({ members: null, pingsEveryRole: null });
  expect(await loadRoleFacts(odd)).toEqual({ members: null, pingsEveryRole: false });
  expect(report).toHaveBeenCalledTimes(4);
});
