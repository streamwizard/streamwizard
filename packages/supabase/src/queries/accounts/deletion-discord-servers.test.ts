import { beforeEach, describe, expect, it } from "bun:test";
import { type AccountDeleterDeps, AccountDeletionStoppedError, createAccountDeleter } from "./deletion";
import type { OwnedDiscordServer } from "./discord-servers";

// An account deletion and the Discord servers the account added our bot to:
// their files and the bot go while the rows that name them are still there.

let steps: string[];
let reported: { context: string; extra?: Record<string, unknown> }[];

const SERVERS: OwnedDiscordServer[] = [
  { guildId: "g1", botIsIn: true, givenRoles: [{ discordUserId: "m1", roleId: "r1" }] },
  { guildId: "g2", botIsIn: false, givenRoles: [] },
  { guildId: "g3", botIsIn: true, givenRoles: [] },
];

function deps(overrides: Partial<AccountDeleterDeps> = {}): AccountDeleterDeps {
  const step = (name: string) => async () => void steps.push(name);
  return {
    getAuthUser: async () => ({ createdAt: "2026-12-06T12:00:00.000Z" }),
    countActiveObsInstances: async () => 0,
    getTwitchUserId: async () => null,
    getDiscordUserId: async () => null,
    listDiscordServers: async () => SERVERS,
    listObsInstances: async () => [],
    deleteDiagnosticsFiles: async () => {},
    deleteTicketFiles: step("their own ticket files"),
    deleteUserData: step("data"),
    deleteAuthUser: step("auth"),
    revokeTwitchToken: step("twitch token"),
    deleteEventSubSubscriptions: step("eventsub"),
    leaveDiscord: step("leave our server"),
    leaveDiscordServer: async ({ guildId, givenRoles }) => {
      steps.push(`leave ${guildId}, ${givenRoles.length} roles`);
    },
    destroyObsInstances: async () => [],
    storage: { deleteObject: step("file"), deletePrefix: async (prefix) => void steps.push(prefix) },
    revokeSockets: async () => {},
    refreshWorkflowLibrary: async () => {},
    trackDeleted: () => {},
    report: (_error, context, extra) => void reported.push({ context, extra }),
    wait: async () => {},
    ...overrides,
  };
}

const fails = (message: string) => async (): Promise<never> => {
  throw new Error(message);
};
const run = (overrides?: Partial<AccountDeleterDeps>, reason: "requested" | "admin" = "requested") =>
  createAccountDeleter(deps(overrides))("u1", { reason, revokeTwitch: true });

beforeEach(() => {
  steps = [];
  reported = [];
});

describe("the account's own Discord servers", () => {
  it("lose their ticket files and the bot before the data goes", async () => {
    expect(await run()).toEqual({ status: "deleted", failedSteps: [] });
    expect(steps).toEqual([
      "their own ticket files",
      "discord-tickets/g1/",
      "discord-tickets/g2/",
      "discord-tickets/g3/",
      "leave g1, 1 roles",
      "leave g3, 0 roles",
      "assets/u1/",
      "data",
      "auth",
    ]);
  });

  it("each get their turn when the bot can't leave one of them", async () => {
    const leaveDiscordServer: AccountDeleterDeps["leaveDiscordServer"] = async ({ guildId }) => {
      if (guildId === "g1") throw new Error("Discord is down");
      steps.push(`leave ${guildId}`);
    };
    expect(await run({ leaveDiscordServer })).toEqual({ status: "deleted", failedSteps: ["discord_servers"] });
    expect(steps).toContain("leave g3");
    expect(reported).toEqual([{ context: "accounts.delete: discord_servers", extra: { userId: "u1", guildId: "g1" } }]);
  });

  it("are named once, however many the bot couldn't leave", async () => {
    expect(await run({ leaveDiscordServer: fails("Discord is down") })).toEqual({ status: "deleted", failedSteps: ["discord_servers"] });
    expect(reported.map(({ extra }) => extra?.guildId)).toEqual(["g1", "g3"]);
  });

  it("are reported when the app has no way to make the bot leave", async () => {
    expect(await run({ leaveDiscordServer: undefined })).toEqual({ status: "deleted", failedSteps: ["discord_servers"] });
    expect(reported).toEqual([{ context: "accounts.delete: discord_servers", extra: { userId: "u1", guildIds: ["g1", "g3"] } }]);

    const botIsGone = { listDiscordServers: async () => [SERVERS[1]!], leaveDiscordServer: undefined };
    expect(await run(botIsGone)).toEqual({ status: "deleted", failedSteps: [] });
  });

  it("count as kept files when storage isn't configured", async () => {
    expect(await run({ storage: null })).toEqual({ status: "deleted", failedSteps: ["ticket_files", "media"] });
  });

  it("stop a deletion that can run again when they can't be listed or their files can't be deleted", async () => {
    await expect(run({ listDiscordServers: fails("db down") }, "admin")).rejects.toThrow("db down");
    const storage = { deleteObject: async () => {}, deletePrefix: fails("r2 down") };
    await expect(run({ storage }, "admin")).rejects.toThrow("r2 down");
    expect(steps).toEqual(["their own ticket files"]);
  });

  it("don't stop the user's own deletion", async () => {
    expect(await run({ listDiscordServers: fails("db down") })).toEqual({ status: "deleted", failedSteps: ["discord_servers"] });
    expect(steps).toEqual(["their own ticket files", "assets/u1/", "data", "auth"]);
  });

  it("are left before a data delete that fails, so the next run finds them and leaves again", async () => {
    await expect(run({ deleteUserData: fails("db down") })).rejects.toBeInstanceOf(AccountDeletionStoppedError);
    expect(steps).toContain("leave g1, 1 roles");
    expect(steps).not.toContain("auth");
  });
});
