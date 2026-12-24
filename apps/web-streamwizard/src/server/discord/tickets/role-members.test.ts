import { afterAll, beforeEach, expect, spyOn, test } from "bun:test";
import * as sentry from "@repo/sentry";
import { env } from "@/lib/env";
import { fakeDiscord } from "../../../../test/fake-discord";
import { loadRoleMembers } from "./role-members";

Object.assign(env, { DISCORD_BOT_TOKEN: "bot-token" });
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

test("asks Discord once with the bot's own account, and remembers the answer", async () => {
  discord.answer({ [counts("500000000000000051")]: () => Response.json({ [MODS]: 3 }) });
  expect(await loadRoleMembers("500000000000000051")).toEqual({ [MODS]: 3 });
  expect(await loadRoleMembers("500000000000000051")).toEqual({ [MODS]: 3 });
  expect(discord.calls.map(({ authorization }) => authorization)).toEqual(["Bot bot-token"]);
});

test("no answer is no count, never a count of nobody", async () => {
  discord.answer({
    [counts("500000000000000052")]: () => new Response("busy", { status: 503 }),
    [counts("500000000000000053")]: () => new Error("gone"),
    [counts("500000000000000054")]: () => Response.json([]),
  });
  for (const guildId of ["500000000000000052", "500000000000000053", "500000000000000054"]) expect([guildId, await loadRoleMembers(guildId)]).toEqual([guildId, null]);
  expect(report).toHaveBeenCalledTimes(3);
});
