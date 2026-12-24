import { afterAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import type { UserIdentity } from "@supabase/supabase-js";

const CHANNEL = "1001";
const LINKED_DISCORD = "500000000000000001";
const OTHER_DISCORD = "500000000000000009";

const identity = (provider: string, accountId: string, row: number): UserIdentity => ({
  id: accountId,
  identity_id: `11111111-0000-4000-8000-00000000000${row}`,
  user_id: "11111111-0000-4000-8000-0000000000aa",
  provider,
  identity_data: { sub: accountId },
});
const twitch = identity("twitch", CHANNEL, 1);
const discord = identity("discord", LINKED_DISCORD, 2);
const otherDiscord = identity("discord", OTHER_DISCORD, 3);

let identities: UserIdentity[];
let signedIn: boolean;
let unlinkFails: boolean;
let signOutFails: boolean;
let dropFails: boolean;
/** Everything that changed, in order. */
let calls: string[];

const redirect = mock((path: string): never => {
  throw new Error(`redirect:${path}`);
});

const supabase = {
  auth: {
    getUserIdentities: async () => ({ data: { identities }, error: null }),
    unlinkIdentity: async (gone: UserIdentity) => {
      if (unlinkFails) return { error: new Error("auth down") };
      calls.push(`unlink ${gone.provider} ${gone.id}`);
      return { error: null };
    },
  },
};

const realNavigation = { ...(await import("next/navigation")) };
mock.module("next/navigation", () => ({ ...realNavigation, redirect }));
const realCache = { ...(await import("next/cache")) };
mock.module("next/cache", () => ({ ...realCache, revalidatePath: () => {} }));
const realSentry = { ...(await import("@repo/sentry")) };
mock.module("@repo/sentry", () => ({ ...realSentry, reportError: () => {} }));
const realAdmin = { ...(await import("@repo/supabase/next/admin")) };
mock.module("@repo/supabase/next/admin", () => ({ ...realAdmin, createAdminClient: () => ({}), supabaseAdmin: {} }));
const realSignOut = { ...(await import("@repo/supabase/next/sign-out")) };
mock.module("@repo/supabase/next/sign-out", () => ({
  ...realSignOut,
  endAllSessions: async () => {
    if (signOutFails) return new Error("auth down");
    calls.push("end all sessions");
    return null;
  },
}));
const realUserQueries = { ...(await import("@repo/supabase/queries/users/user")) };
mock.module("@repo/supabase/queries/users/user", () => ({
  ...realUserQueries,
  getDiscordUserIdByUserId: async () => LINKED_DISCORD,
  deleteDiscordIntegration: async (_client: unknown, userId: string) => {
    if (dropFails) throw new Error("db down");
    calls.push(`delete link ${userId}`);
  },
}));
const realRoles = { ...(await import("@/server/discord/roles")) };
mock.module("@/server/discord/roles", () => ({
  ...realRoles,
  revokeVerifiedRole: async () => void calls.push("take back role"),
}));

const user = { id: "11111111-0000-4000-8000-0000000000aa" };
const auth = await import("@/lib/auth");
spyOn(auth, "tryAuthContext").mockImplementation((async () =>
  signedIn ? { user: { ...user, identities }, broadcasterId: CHANNEL, supabase } : null) as never);
spyOn(auth, "getAuthContextOrRedirect").mockImplementation((async () => ({ user, broadcasterId: CHANNEL, supabase })) as never);
spyOn(auth, "tryUser").mockImplementation((async () => (signedIn ? user : null)) as never);
spyOn(await import("@/lib/tracking/track"), "track").mockImplementation(async () => {});
spyOn(await import("@/lib/overlays/ws-revoke"), "revokeWsSockets").mockImplementation(
  async (userId, scope) => void calls.push(`close ${scope} sockets ${userId}`),
);

const { removeSignInMethod, signOutEverywhere } = await import("./sign-in-methods");
const { unlinkDiscord } = await import("./link-discord");

beforeEach(() => {
  identities = [twitch, discord, otherDiscord];
  signedIn = true;
  unlinkFails = false;
  signOutFails = false;
  dropFails = false;
  calls = [];
});

// Bun keeps a replaced module for the rest of the run.
afterAll(() => {
  mock.restore();
  mock.module("next/navigation", () => realNavigation);
  mock.module("next/cache", () => realCache);
  mock.module("@repo/sentry", () => realSentry);
  mock.module("@repo/supabase/next/admin", () => realAdmin);
  mock.module("@repo/supabase/next/sign-out", () => realSignOut);
  mock.module("@repo/supabase/queries/users/user", () => realUserQueries);
  mock.module("@/server/discord/roles", () => realRoles);
});

describe("removeSignInMethod", () => {
  test("removes one Discord account and leaves the linked one alone", async () => {
    expect(await removeSignInMethod(otherDiscord.identity_id)).toEqual({ error: null });
    expect(calls).toEqual([`unlink discord ${OTHER_DISCORD}`]);
  });

  test("drops the link too when it is the linked Discord", async () => {
    expect(await removeSignInMethod(discord.identity_id)).toEqual({ error: null });
    expect(calls).toEqual([`unlink discord ${LINKED_DISCORD}`, "take back role", `delete link ${user.id}`]);
  });

  test("keeps the Twitch account the channel belongs to", async () => {
    expect((await removeSignInMethod(twitch.identity_id)).error).toContain("your channel belongs to");
    expect(calls).toEqual([]);
  });

  test("keeps the last one", async () => {
    identities = [discord];
    expect((await removeSignInMethod(discord.identity_id)).error).toContain("only way into your account");
    expect(calls).toEqual([]);
  });

  test("touches nothing for a method that isn't on this account", async () => {
    expect((await removeSignInMethod("22222222-0000-4000-8000-000000000001")).error).toContain("already gone");
    expect((await removeSignInMethod("not-an-id")).error).toContain("doesn't exist");
    signedIn = false;
    expect(await removeSignInMethod(discord.identity_id)).toEqual({ error: "Unauthorized" });
    expect(calls).toEqual([]);
  });

  test("keeps the link when Auth didn't remove the sign-in", async () => {
    unlinkFails = true;
    expect((await removeSignInMethod(discord.identity_id)).error).toContain("Couldn't remove");
    expect(calls).toEqual([]);
  });

  test("says what is left when only the link stayed", async () => {
    dropFails = true;
    expect((await removeSignInMethod(discord.identity_id)).error).toContain("still linked");
  });
});

describe("unlinkDiscord", () => {
  test("removes every Discord sign-in, then the link", async () => {
    await unlinkDiscord();
    expect(calls).toEqual([
      `unlink discord ${LINKED_DISCORD}`,
      `unlink discord ${OTHER_DISCORD}`,
      "take back role",
      `delete link ${user.id}`,
    ]);
  });

  test("keeps everything when Discord is the only way in", async () => {
    identities = [discord, otherDiscord];
    await expect(unlinkDiscord()).rejects.toThrow("discordRole=unlink_blocked");
    expect(calls).toEqual([]);
  });
});

describe("signOutEverywhere", () => {
  test("ends every session and closes the live connections", async () => {
    await expect(signOutEverywhere()).rejects.toThrow("redirect:/login");
    expect(calls).toEqual(["end all sessions", `close session sockets ${user.id}`]);
  });

  test("says so when Auth couldn't", async () => {
    signOutFails = true;
    expect((await signOutEverywhere()).error).toContain("still signed in");
    expect(calls).toEqual([]);
  });
});
