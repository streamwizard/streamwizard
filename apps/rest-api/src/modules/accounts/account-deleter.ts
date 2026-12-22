import type { UserDeletedReason } from "@repo/types/platform-events";

// The steps of an account deletion, in order, with every collaborator
// injected (delete-account.ts wires the real ones). Steps that only reach
// outside systems are best-effort: a failure is reported and the deletion
// goes on. The data and the sign-in account are not: a failure there throws.

// admin: a permanent ban came due (jobs/banned-accounts.ts).
export type DeleteAccountReason = Extract<UserDeletedReason, "twitch_revoked" | "inactive" | "admin">;

export interface DeleteAccountOptions {
  reason: DeleteAccountReason;
  // Revoke the Twitch token and delete the channel's EventSub subscriptions.
  // Off for twitch_revoked: the user already did that on Twitch.
  revokeTwitch: boolean;
  /**
   * Asked right before the first step that can't be undone. False stops the
   * deletion with nothing touched. For jobs, whose list can be minutes old.
   */
  stillDue?: () => Promise<boolean>;
}

export type DeleteAccountStatus = "deleted" | "not_found" | "skipped_active_obs" | "no_longer_due";

export interface AccountDeleterDeps {
  /** Null when there is no such account. */
  getAuthUser: (userId: string) => Promise<{ createdAt: string } | null>;
  countActiveObsInstances: (userId: string) => Promise<number>;
  getTwitchUserId: (userId: string) => Promise<string | null>;
  getDiscordUserId: (userId: string) => Promise<string | null>;
  revokeTwitchToken: (twitchUserId: string) => Promise<void>;
  deleteEventSubSubscriptions: (twitchUserId: string) => Promise<void>;
  removeVerifiedRole: (discordUserId: string) => Promise<void>;
  /** Destroys the user's Cloud OBS instances on their nodes. */
  destroyCloudObsInstances: (userId: string) => Promise<void>;
  /** Null when R2 isn't configured. */
  files: {
    deleteTicketAttachments: (discordUserId: string) => Promise<unknown>;
    deleteMedia: (userId: string) => Promise<void>;
  } | null;
  /** Emits user.deleted with the reason and wipes every row the user owns. Throws on failure. */
  deleteUserData: (twitchUserId: string, reason: DeleteAccountReason) => Promise<void>;
  /** user.deleted for an account delete_user_data can't find (no Twitch). Never throws. */
  logDeleted: (userId: string, reason: DeleteAccountReason) => Promise<void>;
  /** Removes the sign-in account and ends every session. Throws on failure. */
  deleteAuthUser: (userId: string) => Promise<void>;
  /** Takes the workflows they shared off the cached public library pages. */
  refreshWorkflowLibrary: () => Promise<void>;
  revokeSockets: (userId: string) => Promise<void>;
  /** Takes the email and name off the analytics person and records the deletion. */
  trackDeleted: (userId: string, props: { account_age_days: number | null; reason: DeleteAccountReason }) => void;
  report: (error: unknown, context: string, extra?: Record<string, unknown>) => void;
  now?: () => number;
}

export function createAccountDeleter(deps: AccountDeleterDeps) {
  async function best<T>(step: string, userId: string, run: () => Promise<T>, fallback: T): Promise<T> {
    try {
      return await run();
    } catch (error) {
      deps.report(error, `accounts.delete: ${step}`, { userId });
      return fallback;
    }
  }

  /**
   * Deletes the account and everything it owns. `userId` is the auth user id.
   * Returns not_found when there is no such account (already deleted),
   * skipped_active_obs while a Cloud OBS instance is still up (not for a Twitch
   * revoke), and no_longer_due when options.stillDue says no.
   */
  return async function deleteAccount(userId: string, options: DeleteAccountOptions): Promise<{ status: DeleteAccountStatus }> {
    const authUser = await deps.getAuthUser(userId);
    if (!authUser) return { status: "not_found" };

    // A running Cloud OBS container would be orphaned. The jobs (inactive and
    // banned accounts) try again on their next run; a Twitch revoke can't
    // wait, so it goes ahead as it always has.
    if (options.reason !== "twitch_revoked" && (await deps.countActiveObsInstances(userId)) > 0) {
      return { status: "skipped_active_obs" };
    }

    const twitchUserId = await deps.getTwitchUserId(userId);
    const discordUserId = await best("discord lookup", userId, () => deps.getDiscordUserId(userId), null);

    if (options.stillDue && !(await options.stillDue())) return { status: "no_longer_due" };

    if (twitchUserId && options.revokeTwitch) {
      // Twitch marks EventSub subscriptions revoked but keeps counting them
      // against the quota until they are deleted.
      await best("twitch token", userId, () => deps.revokeTwitchToken(twitchUserId), undefined);
      await best("eventsub", userId, () => deps.deleteEventSubSubscriptions(twitchUserId), undefined);
    }

    // Leaving the account doesn't remove them from the Discord server.
    if (discordUserId) await best("discord role", userId, () => deps.removeVerifiedRole(discordUserId), undefined);

    // Stopped instances still hold a container, config and storage folders. The
    // node needs the instance row to reach them, so this runs while the rows
    // exist. The nightly sweeps remove what a node that is down leaves behind.
    await best("cloud obs", userId, () => deps.destroyCloudObsInstances(userId), undefined);

    // delete_user_data can't reach R2, so the user's files go first: Discord
    // ticket screenshots (it only anonymises the messages) and media library
    // uploads (their rows cascade away with the account). The hourly asset
    // reconciler removes media left behind.
    const files = deps.files;
    if (files) {
      if (discordUserId) await best("ticket attachments", userId, () => files.deleteTicketAttachments(discordUserId), undefined);
      await best("media", userId, () => files.deleteMedia(userId), undefined);
    } else {
      deps.report(new Error("R2 not configured; user files kept"), "accounts.delete: r2 files", { userId });
    }

    if (twitchUserId) {
      await deps.deleteUserData(twitchUserId, options.reason);
    } else {
      // No Twitch link, so delete_user_data can't find them; the auth delete
      // below cascades to public.users. Logged first, while the identity
      // still resolves.
      await deps.logDeleted(userId, options.reason);
    }

    await deps.deleteAuthUser(userId);
    await best("workflow library", userId, () => deps.refreshWorkflowLibrary(), undefined);
    await best("sockets", userId, () => deps.revokeSockets(userId), undefined);

    // The rest of the account's analytics follows the 12-month retention, like
    // a self-service deletion.
    const createdAt = Date.parse(authUser.createdAt);
    const now = deps.now?.() ?? Date.now();
    deps.trackDeleted(userId, {
      account_age_days: Number.isFinite(createdAt) ? Math.floor((now - createdAt) / 86_400_000) : null,
      reason: options.reason,
    });

    return { status: "deleted" };
  };
}
