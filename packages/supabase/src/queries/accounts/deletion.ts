import type { UserDeletedReason } from "@repo/types/platform-events";
import { type PlatformEventIdentity, toPlatformEventIdentity } from "../platform/events";

// The steps of an account deletion, in order, for everything that deletes an
// account: the user's own "Delete account" (web-streamwizard), an admin
// (web-admin), and rest-api on a Twitch revoke, after 24 months without
// activity and 90 days after a ban. Every collaborator is injected:
// accountDeletionRows() has the ones that only need the database, each app
// brings the rest.
//
// Steps that only reach outside systems are best-effort: a failure is reported,
// named in the result, and the deletion goes on. The data and the sign-in
// account are not: a failure there throws an AccountDeletionStoppedError that
// names the same steps, and running the deletion again picks up where it
// stopped. Anything else that throws did so before a step was run.

export type AccountDeletionStep = "ticket_files" | "twitch_token" | "eventsub" | "discord" | "cloud_obs" | "media" | "sockets";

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
  getDiscordUserId: (userId: string) => Promise<string | null>;
  listObsInstances: (userId: string) => Promise<InstanceOnNode[]>;
  /** Deletes the files a Discord user posted in tickets, one `deleteObject` call per file. */
  deleteTicketFiles: (discordUserId: string, deleteObject: (key: string) => Promise<void>) => Promise<unknown>;
  /** Emits user.deleted with the reason and wipes every row the user owns. Throws on failure. */
  deleteUserData: (twitchUserId: string, reason: UserDeletedReason, actorUserId?: string) => Promise<void>;
  /** Who the user.deleted event is about. Null when the profile is already gone. */
  getIdentity: (userId: string) => Promise<PlatformEventIdentity | null>;
  /** user.deleted for an account delete_user_data can't find (no Twitch). Never throws. */
  logDeleted: (userId: string, identity: PlatformEventIdentity, reason: UserDeletedReason, actorUserId?: string) => Promise<void>;
  /** Removes the sign-in account and ends every session. Throws on failure. */
  deleteAuthUser: (userId: string) => Promise<void>;
}

/** The steps outside the database, wired by each app with its own credentials. */
export interface AccountDeletionServices {
  revokeTwitchToken: (twitchUserId: string) => Promise<void>;
  deleteEventSubSubscriptions: (twitchUserId: string) => Promise<unknown>;
  /** Takes the Verified Member role off them in our Discord server. */
  leaveDiscord: (discordUserId: string) => Promise<void>;
  /** Destroys the instances on their nodes and returns the ones that failed (@repo/node-token/teardown). */
  destroyObsInstances: (instances: InstanceOnNode[], userId: string) => Promise<{ instanceId: string; reason: string }[]>;
  /** The bucket with ticket files and media library uploads. Null when it isn't configured. */
  storage: { deleteObject: (key: string) => Promise<void>; deletePrefix: (prefix: string) => Promise<unknown> } | null;
  revokeSockets: (userId: string) => Promise<void>;
  /** Takes the email and name off the analytics person and records the deletion. */
  trackDeleted?: (userId: string, accountAgeDays: number | null, reason: UserDeletedReason) => void | Promise<void>;
  report: (error: unknown, context: string, extra?: Record<string, unknown>) => void;
  now?: () => number;
}

export type AccountDeleterDeps = AccountDeletionRows & AccountDeletionServices;

export function createAccountDeleter(deps: AccountDeleterDeps) {
  /**
   * Deletes the account and everything it owns. `userId` is the auth user id.
   * Returns not_found when there is no such account (already deleted),
   * skipped_active_obs while a Cloud OBS instance is still up (only for an
   * admin or a job), and no_longer_due when options.stillDue says no.
   */
  return async function deleteAccount(userId: string, options: DeleteAccountOptions): Promise<DeleteAccountResult> {
    const { reason } = options;
    const { storage } = deps;
    const failedSteps: AccountDeletionStep[] = [];
    async function best<T>(step: AccountDeletionStep, run: () => Promise<T>): Promise<T | null> {
      try {
        return await run();
      } catch (error) {
        deps.report(error, `accounts.delete: ${step}`, { userId });
        failedSteps.push(step);
        return null;
      }
    }

    const authUser = await deps.getAuthUser(userId);
    if (!authUser) return { status: "not_found" };

    // An admin or a job can run this again later, so for them a running Cloud
    // OBS container or a ticket file that can't be deleted stops the deletion.
    // A Twitch revoke and the user's own deletion go ahead.
    const canWait = reason === "inactive" || reason === "admin";
    if (canWait && (await deps.countActiveObsInstances(userId)) > 0) return { status: "skipped_active_obs" };

    const twitchUserId = await deps.getTwitchUserId(userId);
    const getDiscordUserId = () => deps.getDiscordUserId(userId);
    const discordUserId = canWait ? await getDiscordUserId() : await best("discord", getDiscordUserId);

    if (options.stillDue && !(await options.stillDue())) return { status: "no_longer_due" };

    // Files in the bucket that the data delete can't reach. The ticket messages
    // hold the only list of the ticket files and delete_user_data empties it,
    // so those go first: stopping here leaves the account as it was.
    if (!storage) {
      deps.report(new Error("Storage isn't configured; user files kept"), "accounts.delete: storage", { userId });
      if (discordUserId) failedSteps.push("ticket_files");
      failedSteps.push("media");
    } else if (discordUserId) {
      const deleteTicketFiles = () => deps.deleteTicketFiles(discordUserId, (key) => storage.deleteObject(key));
      if (canWait) await deleteTicketFiles();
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

    // Stopped instances still hold a container, config and storage folders. The
    // node needs the instance row to reach them, so this runs while the rows
    // exist. The nightly sweeps remove what a node that is down leaves behind.
    const instances = await best("cloud_obs", () => deps.listObsInstances(userId));
    if (instances?.length) {
      const failures = (await best("cloud_obs", () => deps.destroyObsInstances(instances, userId))) ?? [];
      for (const { instanceId, reason: why } of failures) {
        deps.report(new Error(`Cloud OBS instance not destroyed: ${why}`), "accounts.delete: cloud_obs", { userId, instanceId });
      }
      if (failures.length > 0) failedSteps.push("cloud_obs");
    }

    // Media library uploads: their rows cascade away with the account. The
    // hourly asset reconciler removes files left behind.
    if (storage) await best("media", () => storage.deletePrefix(`assets/${userId}/`));

    // delete_user_data finds the account by its Twitch id and logs user.deleted
    // itself. Without a Twitch link the auth delete below cascades to
    // public.users, and the event is logged after it, with the identity read
    // here. No profile either means an earlier run already got this far.
    let identity: PlatformEventIdentity | null = null;
    if (twitchUserId) {
      try {
        await deps.deleteUserData(twitchUserId, reason, options.actorUserId);
      } catch (error) {
        throw new AccountDeletionStoppedError(error, failedSteps);
      }
    } else {
      try {
        identity = await deps.getIdentity(userId);
      } catch (error) {
        deps.report(error, "accounts.delete: identity", { userId });
        identity = toPlatformEventIdentity(null);
      }
    }

    // Without a Twitch link the data goes with the sign-in account, so it is
    // only gone already when an earlier run removed the profile.
    const dataIsGone = twitchUserId !== null || identity === null;
    try {
      await deps.deleteAuthUser(userId);
    } catch (error) {
      throw dataIsGone ? new SignInAccountLeftError(error, failedSteps) : new AccountDeletionStoppedError(error, failedSteps);
    } finally {
      // The error above holds this same list, so a failure here is on it too.
      await best("sockets", () => deps.revokeSockets(userId));
    }
    if (identity) await deps.logDeleted(userId, identity, reason, options.actorUserId);

    // The rest of the account's analytics follows the 12-month retention.
    const createdAt = Date.parse(authUser.createdAt);
    const now = deps.now?.() ?? Date.now();
    await deps.trackDeleted?.(userId, Number.isFinite(createdAt) ? Math.floor((now - createdAt) / 86_400_000) : null, reason);

    return { status: "deleted", failedSteps };
  };
}
