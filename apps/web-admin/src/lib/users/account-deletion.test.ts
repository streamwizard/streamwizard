import { beforeEach, expect, mock, test } from "bun:test";
import type { AccountDeleterDeps, DeleteAccountOptions } from "@repo/supabase/queries/accounts/deletion";

// What web-admin brings to the shared deletion: who it runs for, the Discord
// ban or role removal, and node calls in the admin's name.

const ADMIN = "aaaaaaaa-0000-4000-8000-000000000001";
const TARGET = "bbbbbbbb-0000-4000-8000-000000000002";

let services: AccountDeleterDeps;
let runs: { userId: string; options: DeleteAccountOptions }[];
let calls: string[];
let discordConfigured: boolean;
const env: { POSTHOG_KEY?: string; DISCORD_BOT_TOKEN?: string; DISCORD_GUILD_ID?: string } = {};

// Spread the real exports: bun shares module mocks across test files.
mock.module("@/lib/env", () => ({ env }));
const realPosthog = await import("@repo/posthog/server");
mock.module("@repo/posthog/server", () => ({
  ...realPosthog,
  trackServer: (userId: string, event: string, properties: unknown, options: unknown) => {
    calls.push(JSON.stringify([userId, event, properties, options]));
  },
}));
const realDeletion = await import("@repo/supabase/queries/accounts/deletion");
mock.module("@repo/supabase/queries/accounts/deletion", () => ({
  ...realDeletion,
  createAccountDeleter: (deps: AccountDeleterDeps) => {
    services = deps;
    return async (userId: string, options: DeleteAccountOptions) => {
      runs.push({ userId, options });
      return { status: "deleted", failedSteps: [] };
    };
  },
}));
const realTeardown = await import("@repo/node-token/teardown");
mock.module("@repo/node-token/teardown", () => ({
  ...realTeardown,
  destroyInstancesOnNodes: async (_instances: unknown, userId: string, options: { adminUserId?: string }) => {
    calls.push(`destroy for ${userId} by ${options.adminUserId}`);
    return [];
  },
}));
const realDiscord = await import("@repo/supabase/queries/discord/discord");
mock.module("@repo/supabase/queries/discord/discord", () => ({
  ...realDiscord,
  getGuildSettings: async () => ({ verified_role_id: "role-9" }),
}));
const realApi = await import("@/lib/discord/api");
mock.module("@/lib/discord/api", () => ({
  ...realApi,
  getDiscordContext: () =>
    discordConfigured
      ? {
          guildId: "guild-1",
          api: {
            members: {
              ban: async (id: string) => void calls.push(`ban ${id}`),
              removeRole: async (id: string, role: string) => void calls.push(`remove ${role} from ${id}`),
            },
          },
        }
      : null,
}));

const discordApi = await import("@repo/discord-api");
mock.module("@repo/discord-api", () => ({
  ...discordApi,
  createServerLeaver: ({ ownGuildId, botToken }: { ownGuildId?: string; botToken?: string }) => async ({ guildId }: { guildId: string }) =>
    void calls.push(`leave ${guildId} with ${botToken}, never ${ownGuildId}`),
}));

const { deleteUserAccount } = await import("./account-deletion");

beforeEach(() => {
  runs = [];
  calls = [];
  discordConfigured = true;
  env.POSTHOG_KEY = "phc_test";
  env.DISCORD_BOT_TOKEN = "bot-token";
  env.DISCORD_GUILD_ID = "guild-1";
});

test("runs the shared deletion as an admin, with the admin on the event and the node calls", async () => {
  await deleteUserAccount(TARGET, { actorUserId: ADMIN, banDiscord: false });
  expect(runs).toEqual([{ userId: TARGET, options: { reason: "admin", revokeTwitch: true, actorUserId: ADMIN } }]);
  await services.destroyObsInstances([], TARGET);
  expect(calls).toEqual([`destroy for ${TARGET} by ${ADMIN}`]);
});

test("bans them from the Discord server, or only takes the role off", async () => {
  await deleteUserAccount(TARGET, { actorUserId: ADMIN, banDiscord: true });
  await services.leaveDiscord("d1");
  await deleteUserAccount(TARGET, { actorUserId: ADMIN, banDiscord: false });
  await services.leaveDiscord("d1");
  expect(calls).toEqual(["ban d1", "remove role-9 from d1"]);
});

test("without Discord set up, only an asked-for ban counts as failed", async () => {
  discordConfigured = false;
  await deleteUserAccount(TARGET, { actorUserId: ADMIN, banDiscord: true });
  await expect(services.leaveDiscord("d1")).rejects.toThrow("Discord isn't configured");
  await deleteUserAccount(TARGET, { actorUserId: ADMIN, banDiscord: false });
  await services.leaveDiscord("d1");
  expect(calls).toEqual([]);
});

test("the bot leaves the servers they added it to, and without its token that step counts as failed", async () => {
  await deleteUserAccount(TARGET, { actorUserId: ADMIN, banDiscord: false });
  expect(services.ownGuildId).toBe("guild-1");
  await services.leaveDiscordServer?.({ guildId: "guild-2", botIsIn: true, givenRoles: [] });
  expect(calls).toEqual(["leave guild-2 with bot-token, never guild-1"]);

  delete env.DISCORD_BOT_TOKEN;
  await deleteUserAccount(TARGET, { actorUserId: ADMIN, banDiscord: false });
  expect(services.leaveDiscordServer).toBeUndefined();
});

test("takes the email and name off the PostHog person", async () => {
  await deleteUserAccount(TARGET, { actorUserId: ADMIN, banDiscord: false });
  await services.trackDeleted(TARGET, 12, "admin");
  expect(calls).toEqual([
    JSON.stringify([TARGET, "account_deleted", { account_age_days: 12, reason: "admin" }, { person: { email: null, name: null } }]),
  ]);
});

test("without a PostHog key that step fails, so the admin reads that the email is still there", async () => {
  delete env.POSTHOG_KEY;
  await deleteUserAccount(TARGET, { actorUserId: ADMIN, banDiscord: false });
  expect(() => services.trackDeleted(TARGET, 12, "admin")).toThrow("POSTHOG_KEY");
  expect(calls).toEqual([]);
});
