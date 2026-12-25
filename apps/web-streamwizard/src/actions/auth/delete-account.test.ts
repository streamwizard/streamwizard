import { afterAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import type { AccountDeleterDeps, DeleteAccountOptions, DeleteAccountResult } from "@repo/supabase/queries/accounts/deletion";
import { env } from "@/lib/env";
import { fakeDiscord } from "../../../test/fake-discord";

const USER = { id: "11111111-0000-4000-8000-000000000001", created_at: "2026-01-01T00:00:00.000Z" };

let signedIn: boolean;
let outcome: () => Promise<DeleteAccountResult>;
let runs: { userId: string; options: DeleteAccountOptions }[];
let deps: AccountDeleterDeps | null;

const redirect = mock((path: string): never => {
  throw new Error(`redirect:${path}`);
});

const realNavigation = { ...(await import("next/navigation")) };
mock.module("next/navigation", () => ({ ...realNavigation, redirect }));
const realSentry = { ...(await import("@repo/sentry")) };
mock.module("@repo/sentry", () => ({ ...realSentry, reportError: () => {} }));
const realAdmin = { ...(await import("@repo/supabase/next/admin")) };
mock.module("@repo/supabase/next/admin", () => ({ ...realAdmin, createAdminClient: () => ({}), supabaseAdmin: {} }));
const realDeletion = { ...(await import("@repo/supabase/queries/accounts/deletion")) };
mock.module("@repo/supabase/queries/accounts/deletion", () => ({
  ...realDeletion,
  createAccountDeleter: (given: AccountDeleterDeps) => {
    deps = given;
    return (userId: string, options: DeleteAccountOptions) => {
      runs.push({ userId, options });
      return outcome();
    };
  },
}));

spyOn(await import("@/lib/auth"), "tryUser").mockImplementation((async () => (signedIn ? USER : null)) as never);
const track = spyOn(await import("@/lib/tracking/track"), "track").mockImplementation(async () => {});

const OWN_SERVER = "500000000000000099";
const discordEnv = { DISCORD_BOT_TOKEN: env.DISCORD_BOT_TOKEN, DISCORD_GUILD_ID: env.DISCORD_GUILD_ID };
Object.assign(env, { DISCORD_BOT_TOKEN: "bot-token", DISCORD_GUILD_ID: OWN_SERVER });

const { deleteAccount } = await import("./delete-account");

beforeEach(() => {
  signedIn = true;
  outcome = async () => ({ status: "deleted", failedSteps: [] });
  runs = [];
  deps = null;
  redirect.mockClear();
  track.mockClear();
});

// Bun keeps a replaced module for the rest of the run.
afterAll(() => {
  mock.restore();
  Object.assign(env, discordEnv);
  mock.module("next/navigation", () => realNavigation);
  mock.module("@repo/sentry", () => realSentry);
  mock.module("@repo/supabase/next/admin", () => realAdmin);
  mock.module("@repo/supabase/queries/accounts/deletion", () => realDeletion);
});

describe("deleteAccount", () => {
  test("deletes the signed-in user's own account and says goodbye", async () => {
    await expect(deleteAccount()).rejects.toThrow("redirect:/goodbye");
    expect(runs).toEqual([{ userId: USER.id, options: { reason: "requested", revokeTwitch: true } }]);
  });

  test("deletes nothing when nobody is signed in", async () => {
    signedIn = false;
    expect(await deleteAccount()).toEqual({ success: false, error: expect.any(String) });
    expect(runs).toEqual([]);
  });

  test("keeps the user on the page with an error when the deletion fails", async () => {
    outcome = async () => {
      throw new Error("db down");
    };
    expect(await deleteAccount()).toEqual({ success: false, error: expect.stringContaining("Couldn't delete your account") });
    expect(redirect).not.toHaveBeenCalled();
  });

  test("says the deletion isn't finished when only the sign-in account is left", async () => {
    outcome = async () => {
      throw new realDeletion.SignInAccountLeftError(new Error("auth down"), []);
    };
    expect(await deleteAccount()).toEqual({ success: false, error: expect.stringContaining("Couldn't finish deleting") });
  });

  test("takes the bot out of the Discord servers they added it to, and never out of our own", async () => {
    const guildId = "500000000000000021";
    const discord = fakeDiscord();
    discord.answer({ [`DELETE /users/@me/guilds/${guildId}`]: () => new Response(null, { status: 204 }) });
    try {
      await expect(deleteAccount()).rejects.toThrow("redirect:/goodbye");
      await deps?.leaveDiscordServer?.({ guildId, botIsIn: true, givenRoles: [] });
      expect(discord.asked()).toEqual([`DELETE /users/@me/guilds/${guildId}`]);
      expect(deps?.ownGuildId).toBe(OWN_SERVER);
      await expect(deps?.leaveDiscordServer?.({ guildId: OWN_SERVER, botIsIn: true, givenRoles: [] })).rejects.toThrow("own server");
    } finally {
      discord.restore();
    }
  });

  test("takes the email off the analytics person of the user who left", async () => {
    await expect(deleteAccount()).rejects.toThrow("redirect:/goodbye");
    await deps?.trackDeleted?.(USER.id, 12, "requested");
    expect(track).toHaveBeenCalledWith("account_deleted", { account_age_days: 12 }, USER, { profile: "forget" });
  });
});
