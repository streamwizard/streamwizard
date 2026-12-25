import type { UserDeletedReason } from "@repo/types/platform-events";
import { type OwnedDiscordServer, serverTicketFilesPrefix } from "./discord-servers";

// The steps of an account deletion, in order, for everything that deletes an
// account: the user's own "Delete account" (web-streamwizard, and rest-api for
// the phone app), an admin (web-admin), and rest-api 7 days after a Twitch
// disconnect, after 24 months without activity and 90 days after a ban. Every
// collaborator is injected: accountDeletionRows() has the ones that only need
// the database, each app brings the rest.
//
// Steps that only reach outside systems are best-effort: one that fails is
// tried again, and after the last try it is reported, named in the result, and
// the deletion goes on. The data and the sign-in account are not: a failure
// there throws an AccountDeletionStoppedError that names the same steps, and
// running the deletion again picks up where it stopped. Anything else that
// throws did so before a step was run.

export type AccountDeletionStep =
  | "ticket_files"
  | "twitch_token"
  | "eventsub"
  | "discord"
  | "discord_servers"
  | "cloud_obs"
  | "media"
  | "diagnostics"
  | "sockets"
  | "workflow_library"
  | "analytics";

export interface DeleteAccountOptions {
  reason: UserDeletedReason;
  // Revoke the Twitch token and delete the channel's EventSub subscriptions.
  // Off for twitch_revoked: the user already did that on Twitch.
  revokeTwitch: boolean;
  /** The admin who deletes the account, for the user.deleted event. */
  actorUserId?: string;
  /**
   * Asked right before the first step that can't be undone. False stops the
   * deletion with nothing touched. For jobs, whose list can be minutes old.
   */
  stillDue?: () => Promise<boolean>;
}

export type DeleteAccountResult =
  | { status: "deleted"; failedSteps: AccountDeletionStep[] }
  | { status: "not_found" | "skipped_active_obs" | "no_longer_due" };

export type DeleteAccountStatus = DeleteAccountResult["status"];

/**
 * The deletion stopped with the account's data still there, after the steps
 * outside the database ran. `failedSteps` are the ones that didn't work: the
 * next run may not find what they left behind, so show them. `cause` is what
 * stopped it.
 */
export class AccountDeletionStoppedError extends Error {
  constructor(
    cause: unknown,
    readonly failedSteps: AccountDeletionStep[],
  ) {
    super(cause instanceof Error ? cause.message : "The account deletion stopped", { cause });
    this.name = "AccountDeletionStoppedError";
  }
}

/** The data is gone but the sign-in account isn't. Running the deletion again finishes it. */
export class SignInAccountLeftError extends AccountDeletionStoppedError {
  constructor(cause: unknown, failedSteps: AccountDeletionStep[]) {
    super(cause, failedSteps);
    this.message = "The account's data is deleted but its sign-in account is not";
    this.name = "SignInAccountLeftError";
  }
}

interface InstanceOnNode {
  id: string;
  nodeId: string;
  apiUrl: string | null;
}

/** The steps that only need the database. accountDeletionRows() makes them from a service-role client. */
export interface AccountDeletionRows {
  /** Null when there is no such account. */
  getAuthUser: (userId: string) => Promise<{ createdAt: string } | null>;
  countActiveObsInstances: (userId: string) => Promise<number>;
  getTwitchUserId: (userId: string) => Promise<string | null>;
  /** The Discord account they connected in their settings: the only one that can have a role in our server. */
  getDiscordUserId: (userId: string) => Promise<string | null>;
  /** The Discord servers they added our bot to. */
  listDiscordServers: (userId: string) => Promise<OwnedDiscordServer[]>;
  /** Deletes a row that says StreamWizard's own server is theirs, and only that row. False: there is none, as it should be. */
  dropOwnServerRow: (userId: string, ownGuildId: string) => Promise<boolean>;
  listObsInstances: (userId: string) => Promise<InstanceOnNode[]>;
  /** Deletes the files of the diagnostics they sent from the Live app. Their rows go with deleteUserData. Throws on failure. */
  deleteDiagnosticsFiles: (userId: string) => Promise<void>;
  /** Deletes the files they posted in tickets, with any Discord account of theirs, one `deleteObject` call per file. */
  deleteTicketFiles: (userId: string, deleteObject: (key: string) => Promise<void>) => Promise<unknown>;
  /**
   * Emits user.deleted with the reason and wipes every row the user owns, with
   * or without a Twitch link. Does nothing when an earlier run already did.
   * Throws on failure.
   */
  deleteUserData: (userId: string, reason: UserDeletedReason, actorUserId?: string) => Promise<void>;
  /** Removes the sign-in account and ends every session. Throws on failure. */
  deleteAuthUser: (userId: string) => Promise<void>;
}

/** The steps outside the database, wired by each app with its own credentials. */
export interface AccountDeletionServices {
  revokeTwitchToken: (twitchUserId: string) => Promise<void>;
  deleteEventSubSubscriptions: (twitchUserId: string) => Promise<unknown>;
  /** Takes the Verified Member role off them in our Discord server. */
  leaveDiscord: (discordUserId: string) => Promise<void>;
  /** StreamWizard's own Discord server, which is nobody's to delete. Undefined in an app that runs without it. */
  ownGuildId: string | undefined;
  /**
   * Takes the roles the bot gave off again, as many as it can in a short time,
   * and makes the bot leave the server. A server it already left counts as
   * done. createServerLeaver() of @repo/discord-api, a new one per deletion.
   * Undefined without a bot token: the step is then reported as failed.
   */
  leaveDiscordServer: ((server: OwnedDiscordServer) => Promise<void>) | undefined;
  /** Destroys the instances on their nodes and returns the ones that failed (@repo/node-token/teardown). */
  destroyObsInstances: (instances: InstanceOnNode[], userId: string) => Promise<{ instanceId: string; reason: string }[]>;
  /** The bucket with ticket files and media library uploads. Null when it isn't configured. */
  storage: { deleteObject: (key: string) => Promise<void>; deletePrefix: (prefix: string) => Promise<unknown> } | null;
  revokeSockets: (userId: string) => Promise<void>;
  /** Takes the workflows they shared off the cached public library pages. */
  refreshWorkflowLibrary: () => Promise<void>;
  /** Takes the email and name off the PostHog person and records the deletion. */
  trackDeleted: (userId: string, accountAgeDays: number | null, reason: UserDeletedReason) => void | Promise<void>;
  report: (error: unknown, context: string, extra?: Record<string, unknown>) => void;
  now?: () => number;
  /** Waits before a step is tried again. */
  wait?: (ms: number) => Promise<void>;
}

/** How long to wait before each new try of a step outside the database. */
const RETRY_WAITS_MS = [1000, 3000];

export type AccountDeleterDeps = AccountDeletionRows & AccountDeletionServices;

export function createAccountDeleter(deps: AccountDeleterDeps) {
  const wait = deps.wait ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));

  /**
   * Deletes the account and everything it owns. `userId` is the auth user id.
   * Returns not_found when there is no such account (already deleted),
   * skipped_active_obs while a Cloud OBS instance is still up (only for an
   * admin, or an inactive or banned account), and no_longer_due when
   * options.stillDue says no.
   */
  return async function deleteAccount(userId: string, options: DeleteAccountOptions): Promise<DeleteAccountResult> {
    const { reason } = options;
    const { storage, ownGuildId, leaveDiscordServer } = deps;
    const failedSteps: AccountDeletionStep[] = [];
    async function best<T>(step: AccountDeletionStep, run: () => Promise<T>, extra?: Record<string, unknown>): Promise<T | null> {
      for (let attempt = 0; ; attempt++) {
        try {
          return await run();
        } catch (error) {
          const waitMs = RETRY_WAITS_MS[attempt];
          if (waitMs !== undefined) {
            await wait(waitMs);
            continue;
          }
          deps.report(error, `accounts.delete: ${step}`, { userId, ...extra });
          if (!failedSteps.includes(step)) failedSteps.push(step);
          return null;
        }
      }
    }

    const authUser = await deps.getAuthUser(userId);
    if (!authUser) return { status: "not_found" };

    // A running Cloud OBS container stops the deletion, unless the user asked
    // for it themselves, here or by disconnecting on Twitch.
    const waitsForObs = reason === "inactive" || reason === "admin";
    if (waitsForObs && (await deps.countActiveObsInstances(userId)) > 0) return { status: "skipped_active_obs" };

    // An admin or a job can run this again later, so for them a ticket file
    // that can't be deleted stops the deletion. The user's own goes ahead.
    const canRunAgain = reason !== "requested";

    const twitchUserId = await deps.getTwitchUserId(userId);
    const getDiscordUserId = () => deps.getDiscordUserId(userId);
    const discordUserId = canRunAgain ? await getDiscordUserId() : await best("discord", getDiscordUserId);
    const listServers = () => deps.listDiscordServers(userId);
    const listed = (canRunAgain ? await listServers() : await best("discord_servers", listServers)) ?? [];
    const servers = listed.filter(({ guildId }) => guildId !== ownGuildId);
    // This can take minutes, and another account can take a server over in the
    // meantime. So each step outside the database first asks whose it is now.
    const stillTheirs = async (guildId: string) => (await listServers()).find((server) => server.guildId === guildId);

    if (options.stillDue && !(await options.stillDue())) return { status: "no_longer_due" };

    // The data delete takes everything of the servers that are in their name.
    // Ours never is, and if somebody ever put it there, only that goes.
    if (ownGuildId && (await deps.dropOwnServerRow(userId, ownGuildId))) {
      const error = new Error("StreamWizard's own server was in this account's name");
      deps.report(error, "accounts.delete: own_server", { userId, guildId: ownGuildId });
    }

    // Files in the bucket that the data delete can't reach. The ticket messages
    // hold the only list of the ticket files and delete_user_data empties it,
    // so those go first: stopping here leaves the account as it was. The same
    // goes for the tickets of other people in this account's own servers.
    if (!storage) {
      deps.report(new Error("Storage isn't configured; user files kept"), "accounts.delete: storage", { userId });
      failedSteps.push("ticket_files", "media");
    } else {
      const deleteTicketFiles = async () => {
        await deps.deleteTicketFiles(userId, (key) => storage.deleteObject(key));
        for (const { guildId } of servers) {
          if (await stillTheirs(guildId)) await storage.deletePrefix(serverTicketFilesPrefix(guildId));
        }
      };
      if (canRunAgain) await deleteTicketFiles();
      else await best("ticket_files", deleteTicketFiles);
    }

    if (twitchUserId && options.revokeTwitch) {
      // Twitch marks EventSub subscriptions revoked but keeps counting them
      // against the quota until they are deleted.
      await best("twitch_token", () => deps.revokeTwitchToken(twitchUserId));
      await best("eventsub", () => deps.deleteEventSubSubscriptions(twitchUserId));
    }

    // Leaving the account doesn't remove them from the Discord server.
    if (discordUserId) await best("discord", () => deps.leaveDiscord(discordUserId));

    // The bot leaves the servers they added it to. Only their rows know which
    // servers those are, so before the data goes.
    const serversToLeave = servers.filter(({ botIsIn }) => botIsIn);
    if (leaveDiscordServer) {
      for (const { guildId } of serversToLeave) {
        const leave = async () => {
          const server = await stillTheirs(guildId);
          if (server) await leaveDiscordServer(server);
        };
        await best("discord_servers", leave, { guildId });
      }
    } else if (serversToLeave.length > 0) {
      const guildIds = serversToLeave.map(({ guildId }) => guildId);
      deps.report(new Error("This app can't make the bot leave a server"), "accounts.delete: discord_servers", { userId, guildIds });
      failedSteps.push("discord_servers");
    }

    // Stopped instances still hold a container, config and storage folders. The
    // node needs the instance row to reach them, so this runs while the rows
    // exist. destroyObsInstances has its own tries. What a node that is down
    // leaves behind goes later: the container by the node's own sweep, the
    // storage folders by rest-api's.
    const instances = await best("cloud_obs", () => deps.listObsInstances(userId));
    if (instances?.length) {
      const failures = (await best("cloud_obs", () => deps.destroyObsInstances(instances, userId))) ?? [];
      for (const { instanceId, reason: why } of failures) {
        deps.report(new Error(`Cloud OBS instance not destroyed: ${why}`), "accounts.delete: cloud_obs", { userId, instanceId });
      }
      if (failures.length > 0) failedSteps.push("cloud_obs");
    }

    // Media library uploads: their rows go with the account's data below. The
    // hourly asset reconciler removes files left behind.
    if (storage) await best("media", () => storage.deletePrefix(`assets/${userId}/`));

    // The same for the diagnostics they sent from the Live app: those files are
    // in Supabase, and rest-api's hourly clean-up removes files without a row.
    await best("diagnostics", () => deps.deleteDiagnosticsFiles(userId));

    // delete_user_data_by_user_id finds the account by its user id, logs
    // user.deleted and clears its rows, with or without a Twitch link. When an
    // earlier run already cleared them it does nothing, so the event is logged
    // once.
    try {
      await deps.deleteUserData(userId, reason, options.actorUserId);
    } catch (error) {
      throw new AccountDeletionStoppedError(error, failedSteps);
    }

    try {
      await deps.deleteAuthUser(userId);
    } catch (error) {
      throw new SignInAccountLeftError(error, failedSteps);
    } finally {
      // The error above holds this same list, so a failure here is on it too.
      await best("sockets", () => deps.revokeSockets(userId));
    }

    // Their shared workflows cascaded away with the sign-in account.
    await best("workflow_library", deps.refreshWorkflowLibrary);

    // The rest of the account's analytics follows the 12-month retention.
    const createdAt = Date.parse(authUser.createdAt);
    const now = deps.now?.() ?? Date.now();
    const ageDays = Number.isFinite(createdAt) ? Math.floor((now - createdAt) / 86_400_000) : null;
    await best("analytics", async () => deps.trackDeleted(userId, ageDays, reason));

    return { status: "deleted", failedSteps };
  };
}
