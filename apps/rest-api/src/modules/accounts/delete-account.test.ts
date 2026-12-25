import { afterEach, beforeEach, expect, it, mock } from "bun:test";
import type { AccountDeleterDeps } from "@repo/supabase/queries/accounts/deletion";

// The Discord part of rest-api's account deletion. The steps themselves are
// tested in @repo/supabase, the HTTP side in routes.test.ts.

const env: { DISCORD_BOT_TOKEN?: string; DISCORD_GUILD_ID?: string } = {};
mock.module("@/env", () => ({ env }));
mock.module("@/lib/r2", () => ({ r2: null }));
mock.module("@/lib/ws-server", () => ({ revokeAllUserSockets: async () => {} }));
const upsert = async ([mark]: { role_id: string }[]) => {
  asked.push(`mark ${mark?.role_id}`);
  return { error: null };
};
mock.module("@repo/supabase", () => ({ supabase: { from: () => ({ upsert }) } }));
const realDeletion = await import("@repo/supabase/queries/accounts/deletion");
let deps: AccountDeleterDeps[] = [];
mock.module("@repo/supabase/queries/accounts/deletion", () => ({
  ...realDeletion,
  createAccountDeleter: (given: AccountDeleterDeps) => {
    deps.push(given);
    return async () => ({ status: "deleted", failedSteps: [] });
  },
}));
const { deleteAccount } = await import("./delete-account");

const server = (guildId: string) => ({ guildId, botIsIn: true, givenRoles: [{ discordUserId: "21", roleId: "5" }] });
const deleteOne = () => deleteAccount("user", { reason: "requested", revokeTwitch: true });
const realFetch = globalThis.fetch;
let asked: string[] = [];
beforeEach(() => {
  [deps, asked] = [[], []];
  Object.assign(env, { DISCORD_BOT_TOKEN: "bot", DISCORD_GUILD_ID: "900" });
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    asked.push(`${init?.method} ${url.replace("https://discord.com/api/v10", "")}`);
    return new Response(null, { status: 204 });
  }) as typeof fetch;
});
afterEach(() => void (globalThis.fetch = realFetch));

it("takes the bot's roles off and the bot out of a server they added it to, never out of our own", async () => {
  await deleteOne();
  expect(deps[0]?.ownGuildId).toBe("900");
  await deps[0]?.leaveDiscordServer?.(server("1"));
  expect(asked).toEqual(["mark 5", "DELETE /guilds/1/members/21/roles/5", "DELETE /users/@me/guilds/1"]);
  await expect(deps[0]?.leaveDiscordServer?.(server("900"))).rejects.toThrow("own server");
  expect(asked).toHaveLength(3);
});

it("gives every account its own time for that", async () => {
  await deleteOne();
  await deleteOne();
  expect(deps[0]?.leaveDiscordServer).not.toBe(deps[1]?.leaveDiscordServer);
});

it("has no such step without the bot's token, so the deletion reports it", async () => {
  delete env.DISCORD_BOT_TOKEN;
  await deleteOne();
  expect(deps[0]?.leaveDiscordServer).toBeUndefined();
});
