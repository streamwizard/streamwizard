"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { guidSchema } from "@repo/schemas/ids";
import { reportError } from "@repo/sentry";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import {
  type AccountDeletionStep,
  AccountDeletionStoppedError,
  type DeleteAccountResult,
  SignInAccountLeftError,
} from "@repo/supabase/queries/accounts/deletion";
import { ADMIN_ROLE, deleteUserRole, getAdminRoleId, grantAdminRole } from "@repo/supabase/queries/auth/roles";
import { getAdminUser, removeDiscordSignIn, revokeUserSessions } from "@repo/supabase/queries/users/admin-users";
import { recordPermanentBan, removePermanentBan } from "@repo/supabase/queries/users/banned-accounts";
import { logPlatformEvent } from "@repo/supabase/queries/platform/events";
import { switchOffAllWorkflows } from "@repo/supabase/queries/workflows/manage";
import { stopSharingAllWorkflows } from "@repo/supabase/queries/workflows/shared";
import { deleteDiscordIntegration, getDiscordUserIdByUserId, getTwitchLinkByUserId, type TwitchLink } from "@repo/supabase/queries/users/user";
import { TwitchApi } from "@repo/twitch-api";
import { BAD_INPUT, toActionError } from "@/lib/actions/action-error";
import { logged } from "@/lib/admin-log/logged";
import { requireAdminContext, type AdminContext } from "@/lib/auth/admin-context";
import { getDiscordContext } from "@/lib/discord/api";
import { removeVerifiedRole } from "@/lib/discord/verified-role";
import { actorIdentity, eventIdentity } from "@/lib/platform-events";
import { deleteUserAccount } from "@/lib/users/account-deletion";
import { applyCloudObsPlan, suspendCloudObs } from "@/lib/users/cloud-obs-access";
import { applyDiscordBotAccess } from "@/lib/users/discord-bot-access";
import { PERMANENT_BAN, type BanNote } from "@/lib/users/user-auth";
import { helixFailureMessage } from "@/lib/users/user-eventsub";
import { helixConfigured, loadUserEventSub } from "@/lib/users/user-eventsub-server";
import { userDisplayName } from "@/lib/users/users";
import { revokeWsSockets } from "@/lib/ws-revoke";
import type { ResultWithWarnings } from "@/types/users";

// Admin actions on one user (/users/[id]). Plan grants live in
// actions/users/subscriptions.ts. Role and Discord changes are logged to
// platform_events by the triggers on user_roles and integrations_discord,
// so these don't emit their own events. Role changes pass the acting admin
// to the database, which puts them on the event.

type Result = { error: string | null };

interface ResyncResult extends Result {
  created: number;
  deleted: number;
  /** Creates or deletes Twitch refused, with its message. */
  failed: { type: string; message: string }[];
}

const NO_USER = "That user doesn't exist.";
const noResync = () => ({ created: 0, deleted: 0, failed: [] });

const setAdminSchema = z.object({ userId: guidSchema, admin: z.boolean() });
const removeTotpSchema = z.object({ userId: guidSchema, factorId: guidSchema });
const banSchema = z.object({
  userId: guidSchema,
  // The log keeps the first 500 characters.
  reason: z
    .string()
    .max(2000)
    .transform((reason) => reason.trim().slice(0, 500)),
  banDiscord: z.boolean(),
  stopEventSub: z.boolean(),
});
const unbanSchema = z.object({ userId: guidSchema, unbanDiscord: z.boolean() });
const deleteSchema = z.object({ userId: guidSchema, confirmation: z.string().max(500), banDiscord: z.boolean() });

const userPath = (userId: string) => `/users/${userId}`;

function revalidateUser(userId: string) {
  revalidatePath(userPath(userId), "layout");
  revalidatePath("/users");
}

/** Signs the user out everywhere: GoTrue sessions and dashboard sockets. False when the sessions couldn't be ended. */
async function endAllSessions(userId: string, where: string): Promise<boolean> {
  await revokeWsSockets(userId, "session");
  try {
    await revokeUserSessions(supabaseAdmin, userId);
    return true;
  } catch (e) {
    reportError(e, where);
    return false;
  }
}

/** Removes every second factor on the account. False when they couldn't be read or one couldn't be removed. */
async function removeAllFactors(userId: string, where: string): Promise<boolean> {
  const { data, error } = await supabaseAdmin.auth.admin.mfa.listFactors({ userId });
  if (error) {
    reportError(error, where);
    return false;
  }
  for (const factor of data.factors) {
    const { error: deleteError } = await supabaseAdmin.auth.admin.mfa.deleteFactor({ id: factor.id, userId });
    if (deleteError) {
      reportError(deleteError, where);
      return false;
    }
  }
  return true;
}

const SET_ADMIN_FAILED = "Couldn't change the admin role. Try again?";

export async function setAdminRoleAction(userId: string, admin: boolean): Promise<Result> {
  try {
    const ctx = await requireAdminContext();
    const parsed = setAdminSchema.safeParse({ userId, admin });
    if (!parsed.success) return { error: NO_USER };
    const action = parsed.data.admin ? "users.grant-admin" : "users.remove-admin";
    return await logged(ctx.userId, action, { userId: parsed.data.userId }, () =>
      setAdminRole(ctx, parsed.data.userId, parsed.data.admin),
    );
  } catch (e) {
    return toActionError(e, "users.set-admin", SET_ADMIN_FAILED);
  }
}

async function setAdminRole(ctx: AdminContext, userId: string, admin: boolean): Promise<Result> {
  const { userId: actorId, adminClient: client } = ctx;
  const failed = { error: SET_ADMIN_FAILED };
  if (!admin && actorId === userId) return { error: "You can't remove your own admin role." };

  let existing: string | null;
  try {
    existing = await getAdminRoleId(client, userId);
  } catch (e) {
    reportError(e, "users.set-admin");
    return failed;
  }

  if (admin && !existing) {
    // An authenticator the account already has was set up before it was an
    // admin's, so it doesn't carry over: the new admin sets one up at their
    // first sign-in as an admin. Sessions end first, so none is left to add
    // another one in between.
    if (!(await endAllSessions(userId, "users.set-admin-sessions"))) {
      return { error: "Couldn't end their sessions, so the admin role was not granted. Try again." };
    }
    if (!(await removeAllFactors(userId, "users.set-admin-factors"))) {
      return { error: "Couldn't reset their authenticator, so the admin role was not granted. Try again." };
    }
    let inserted: string;
    try {
      inserted = await grantAdminRole(client, userId, actorId);
    } catch (e) {
      reportError(e, "users.set-admin");
      return failed;
    }
    // The new admin has no second factor yet, so whichever session enrols one
    // first becomes a full admin. Only a sign-in made after the grant may.
    const ended = await endAllSessions(userId, "users.set-admin-sessions");
    if (!ended) {
      try {
        await deleteUserRole(client, inserted, actorId);
      } catch (e) {
        reportError(e, "users.set-admin-rollback");
        revalidateUser(userId);
        return { error: "They're an admin now, but their old sessions are still signed in. Remove their admin role, then try again." };
      }
      return { error: "Couldn't end their sessions, so the admin role was not granted. Try again." };
    }
  }
  // Granted before, maybe by a run that couldn't end their sessions.
  if (admin && existing && actorId !== userId && !(await endAllSessions(userId, "users.set-admin-sessions"))) {
    return { error: "They're already an admin, but their old sessions are still signed in. Try again." };
  }
  if (!admin && existing) {
    try {
      await deleteUserRole(client, existing, actorId);
    } catch (e) {
      reportError(e, "users.set-admin");
      return failed;
    }
  }

  revalidateUser(userId);
  return { error: null };
}

export async function unlinkDiscordAction(userId: string): Promise<Result> {
  try {
    const { adminClient: client, userId: actorId } = await requireAdminContext();
    const id = guidSchema.safeParse(userId);
    if (!id.success) return { error: NO_USER };

    const result = await logged(actorId, "users.unlink-discord", { userId: id.data }, () => unlinkDiscord(client, id.data));
    if (!result.error) revalidateUser(id.data);
    return result;
  } catch (error) {
    return toActionError(error, "users.unlink-discord", "Couldn't unlink Discord. Try again?");
  }
}

async function unlinkDiscord(client: AdminContext["adminClient"], userId: string): Promise<Result> {
  // The sign-in first: while it is there, that Discord account still opens this one.
  const signIn = await removeDiscordSignIn(client, userId);
  if (signIn === "last_method") return { error: "Discord is their only way to sign in, so it can't be unlinked." };

  const discordUserId = await getDiscordUserIdByUserId(client, userId);
  if (!discordUserId) return { error: signIn === "none" ? "This user has no Discord account linked." : null };

  // Best effort, like the user's own unlink: take back the Verified Member
  // role. A Discord failure must not block the unlink itself.
  const discord = getDiscordContext();
  if (discord) {
    try {
      await removeVerifiedRole(client, discord, discordUserId);
    } catch (error) {
      reportError(error, "users.unlink-discord-role");
    }
  }

  await deleteDiscordIntegration(client, userId);
  return { error: null };
}

/**
 * Creates the channel's missing subscriptions and deletes its dead ones, the
 * same repair a login does plus the cleanup. Webhook creates need
 * TWITCH_WEBHOOK_SECRET; without it they're reported as failed.
 */
export async function resyncEventSubAction(userId: string): Promise<ResyncResult> {
  const empty = noResync();
  try {
    const { adminClient, userId: actorId } = await requireAdminContext();
    const id = guidSchema.safeParse(userId);
    if (!id.success) return { ...empty, error: NO_USER };
    if (!helixConfigured()) return { ...empty, error: "Twitch isn't configured for web-admin." };

    let twitch: TwitchLink | null;
    try {
      twitch = await getTwitchLinkByUserId(adminClient, id.data);
    } catch (readError) {
      reportError(readError, "users.resync-eventsub");
      return { ...empty, error: "Couldn't read their Twitch link. Try again?" };
    }
    if (!twitch) return { ...empty, error: "This user has no Twitch account linked." };
    return await logged(actorId, "users.resync-eventsub", { userId: id.data }, () => resyncEventSub(id.data, twitch));
  } catch (error) {
    return { ...empty, ...toActionError(error, "users.resync-eventsub", "Couldn't resync EventSub. Try again?") };
  }
}

async function resyncEventSub(userId: string, twitch: TwitchLink): Promise<ResyncResult> {
  const state = await loadUserEventSub(twitch.twitch_user_id, twitch.twitch_scopes);
  if (!state.configured) return { ...noResync(), error: state.reason };

  const api = new TwitchApi();
  const failed: ResyncResult["failed"] = [];
  // The admin sees which call failed and its status; Twitch's own text is
  // reported, once, with the first error.
  let firstError: unknown;
  const message = (error: unknown) => {
    firstError ??= error;
    return helixFailureMessage(error);
  };

  let deleted = 0;
  for (const id of state.diff.failedIds) {
    try {
      await api.eventsub.deleteSubscription(id, twitch.twitch_user_id);
      deleted++;
    } catch (error) {
      failed.push({ type: `delete ${id}`, message: message(error) });
    }
  }

  let created = 0;
  for (const sub of state.diff.missing) {
    if (sub.transport.method === "webhook" && !sub.transport.secret) {
      failed.push({ type: sub.type, message: "TWITCH_WEBHOOK_SECRET isn't set for web-admin." });
      continue;
    }
    try {
      await api.eventsub.createSubscription(sub, twitch.twitch_user_id);
      created++;
    } catch (error) {
      failed.push({ type: sub.type, message: message(error) });
    }
  }

  if (failed.length) {
    reportError(firstError ?? new Error(`EventSub resync: ${failed.length} failed`), "users.resync-eventsub", { failed: failed.length });
  }
  revalidatePath(`${userPath(userId)}/eventsub`);
  return { error: null, created, deleted, failed };
}

// ── Second factors ──────────────────────────────────────────────────────────
// For an admin who lost their phone: removing their authenticator signs them
// out everywhere and sends them through /auth/setup on their next sign-in. You can't remove your own (it is
// your only second factor); another admin has to.

const REMOVE_TOTP_FAILED = "Couldn't remove the authenticator. Try again?";

export async function removeUserTotpAction(userId: string, factorId: string): Promise<Result> {
  try {
    const { userId: actorId } = await requireAdminContext();
    const parsed = removeTotpSchema.safeParse({ userId, factorId });
    if (!parsed.success) return { error: "That authenticator is already gone. Reload the page." };
    return await logged(actorId, "users.reset-authenticator", { userId: parsed.data.userId }, () =>
      removeUserTotp(actorId, parsed.data.userId, parsed.data.factorId),
    );
  } catch (error) {
    return toActionError(error, "users.remove-totp", REMOVE_TOTP_FAILED);
  }
}

async function removeUserTotp(actorId: string, userId: string, factorId: string): Promise<Result> {
  if (actorId === userId) return { error: "Another admin has to reset your authenticator." };
  // With no factor left, whichever session enrols a new one first becomes a
  // full admin. Only a sign-in made after the reset may, so every session is
  // ended before the factor goes (none left to race) and again after.
  if (!(await endAllSessions(userId, "users.remove-totp-sessions"))) {
    return { error: "Couldn't end their sessions, so the authenticator was not reset. Try again." };
  }
  const { error } = await supabaseAdmin.auth.admin.mfa.deleteFactor({ id: factorId, userId });
  if (error) {
    reportError(error, "users.remove-totp");
    return { error: REMOVE_TOTP_FAILED };
  }
  await endAllSessions(userId, "users.remove-totp-sessions");
  revalidateUser(userId);
  return { error: null };
}

// ── Ban, unban, delete ──────────────────────────────────────────────────────

const failure = (error: string | null): ResultWithWarnings => ({ error, warnings: [] });

/** After a failed step of a ban: a banned user's page only offers Lift ban. */
const RETRY_BAN = "Lift the ban, then ban them again to retry.";

/**
 * Admins can't be banned or deleted from here: take the role away first, on
 * purpose. No error and no user means there is no profile with that id.
 */
async function guardTarget({ userId: actorId, adminClient }: AdminContext, userId: string) {
  if (actorId === userId) return { error: "You can't do that to your own account.", user: null };
  const user = await getAdminUser(adminClient, userId);
  if (!user) return { error: null, user: null };
  if (user.roles.includes(ADMIN_ROLE)) return { error: "Remove their admin role first.", user: null };
  return { error: null, user };
}

export async function banUserAction(
  userId: string,
  options: { reason: string; banDiscord: boolean; stopEventSub: boolean },
): Promise<ResultWithWarnings> {
  try {
    const ctx = await requireAdminContext();
    const parsed = banSchema.safeParse({ userId, ...options });
    if (!parsed.success) return failure(BAD_INPUT);
    if (!parsed.data.reason) return failure("Write down why. It goes in the log.");
    return await logged(ctx.userId, "users.ban", { userId: parsed.data.userId }, () => banUser(ctx, parsed.data));
  } catch (error) {
    return failure(toActionError(error, "users.ban", "Couldn't ban them. Try again?").error);
  }
}

async function banUser(ctx: AdminContext, options: z.infer<typeof banSchema>): Promise<ResultWithWarnings> {
  const { userId, reason } = options;
  const actorId = ctx.userId;
  const { error: guardError, user } = await guardTarget(ctx, userId);
  if (!user) return failure(guardError ?? "User not found.");

  const discord = options.banDiscord && user.discord ? getDiscordContext() : null;
  const note: BanNote = { reason, by: actorId, at: new Date().toISOString(), discord: !!discord };
  const { error } = await supabaseAdmin.auth.admin.updateUserById(userId, {
    ban_duration: PERMANENT_BAN,
    app_metadata: { ban: note },
  });
  if (error) {
    reportError(error, "users.ban");
    return failure("Couldn't ban them. Try again?");
  }

  const warnings: string[] = [];
  // Every ban from here is permanent: rest-api deletes the account's data 90
  // days from now and keeps only this record, so the ban outlives the account.
  try {
    await recordPermanentBan(supabaseAdmin, {
      userId,
      twitchUserId: user.twitch?.userId ?? null,
      discordUserId: user.discord?.userId ?? null,
      reason,
    });
  } catch (e) {
    reportError(e, "users.ban-record", { userId });
    warnings.push(`Couldn't record the ban for the 90-day cleanup. ${RETRY_BAN}`);
  }

  try {
    await Promise.all([switchOffAllWorkflows(supabaseAdmin, userId), stopSharingAllWorkflows(supabaseAdmin, userId)]);
  } catch (e) {
    reportError(e, "users.ban-workflows", { userId });
    warnings.push(`Couldn't switch their workflows off. ${RETRY_BAN}`);
  }

  // Dashboard sockets ride the session; end them with it.
  await revokeWsSockets(userId, "session");
  try {
    await revokeUserSessions(supabaseAdmin, userId);
  } catch (e) {
    reportError(e, "users.ban-sessions");
    warnings.push("Couldn't end their sessions; they stay signed in until their token expires, within the hour.");
  }

  // Signing in is over, but a container or an encoder doesn't need a session.
  warnings.push(...(await suspendCloudObs(ctx.adminClient, userId)));
  warnings.push(...(await applyDiscordBotAccess(ctx.adminClient, userId)));

  let discordBanned = false;
  if (options.banDiscord && user.discord) {
    if (!discord) {
      warnings.push("Discord isn't configured for web-admin, so they're still in the server.");
    } else {
      try {
        await discord.api.members.ban(user.discord.userId, { reason: `StreamWizard ban: ${reason}` });
        discordBanned = true;
      } catch (e) {
        reportError(e, "users.ban-discord");
        warnings.push("Discord ban failed. The bot needs Ban Members and a role above theirs.");
      }
    }
  }

  if (options.stopEventSub && user.twitch && helixConfigured()) {
    try {
      await new TwitchApi().eventsub.deleteAllSubscriptions(user.twitch.userId);
    } catch (e) {
      reportError(e, "users.ban-eventsub");
      warnings.push(`Couldn't delete their EventSub subscriptions, so chat and alerts keep coming in. ${RETRY_BAN}`);
    }
  }

  const [identity, actor] = await Promise.all([eventIdentity(userId), actorIdentity(actorId)]);
  await logPlatformEvent(
    supabaseAdmin,
    {
      type: "user.banned",
      subjectUserId: userId,
      actorUserId: actorId,
      payload: { ...identity, ...actor, reason, discord_banned: discordBanned },
    },
    "users.platform-event",
  );

  revalidateUser(userId);
  return { error: null, warnings };
}

export async function unbanUserAction(userId: string, options: { unbanDiscord: boolean }): Promise<ResultWithWarnings> {
  try {
    const ctx = await requireAdminContext();
    const parsed = unbanSchema.safeParse({ userId, ...options });
    if (!parsed.success) return failure(BAD_INPUT);
    return await logged(ctx.userId, "users.unban", { userId: parsed.data.userId }, () => unbanUser(ctx, parsed.data));
  } catch (error) {
    return failure(toActionError(error, "users.unban", "Couldn't unban them. Try again?").error);
  }
}

async function unbanUser({ userId: actorId, adminClient }: AdminContext, options: z.infer<typeof unbanSchema>): Promise<ResultWithWarnings> {
  const { userId } = options;
  const user = await getAdminUser(adminClient, userId);
  if (!user) return failure("User not found.");

  const { error } = await supabaseAdmin.auth.admin.updateUserById(userId, { ban_duration: "none", app_metadata: { ban: null } });
  if (error) {
    reportError(error, "users.unban");
    return failure("Couldn't unban them. Try again?");
  }

  const warnings: string[] = [];
  try {
    await removePermanentBan(supabaseAdmin, userId);
  } catch (e) {
    reportError(e, "users.unban-record", { userId });
    warnings.push("Couldn't clear the ban record. Nothing gets deleted while they aren't banned. To clear it, ban them and lift the ban again.");
  }
  // The ban turned these off; a plan that is still running turns them on again.
  warnings.push(...(await applyCloudObsPlan(adminClient, userId)));
  // None of their Discord servers could start anything during the ban.
  warnings.push(...(await applyDiscordBotAccess(adminClient, userId, new Set())));

  let discordUnbanned = false;
  if (options.unbanDiscord && user.discord) {
    const discord = getDiscordContext();
    if (!discord) {
      warnings.push("Discord isn't configured for web-admin, so their server ban stays.");
    } else {
      try {
        await discord.api.members.unban(user.discord.userId, "StreamWizard ban lifted");
        discordUnbanned = true;
      } catch (e) {
        reportError(e, "users.unban-discord");
        warnings.push("Discord unban failed. Unban them in the server settings.");
      }
    }
  }
  if (user.twitch) warnings.push("If their EventSub subscriptions were deleted, run Resync on the EventSub tab.");

  const [identity, actor] = await Promise.all([eventIdentity(userId), actorIdentity(actorId)]);
  await logPlatformEvent(
    supabaseAdmin,
    {
      type: "user.unbanned",
      subjectUserId: userId,
      actorUserId: actorId,
      payload: { ...identity, ...actor, discord_unbanned: discordUnbanned },
    },
    "users.platform-event",
  );

  revalidateUser(userId);
  return { error: null, warnings };
}

/** What the admin reads for a step that failed while the deletion went on. */
function deletionWarning(step: AccountDeletionStep, banDiscord: boolean): string {
  switch (step) {
    case "ticket_files":
      return "Their ticket screenshots are still in storage.";
    case "twitch_token":
      return "Couldn't revoke their Twitch token.";
    case "eventsub":
      return "Couldn't delete all their EventSub subscriptions.";
    case "discord":
      return banDiscord
        ? "Discord ban failed. Ban them in the server settings."
        : "Couldn't take the Verified Member role off them in Discord.";
    case "discord_servers":
      return "Our bot is still in a Discord server they added it to. Sentry says which one.";
    case "cloud_obs":
      return "A Cloud OBS instance is still on its node. Sentry says which one.";
    case "media":
      return "Their media library files are still in storage.";
    case "diagnostics":
      return "Files from the Live app's diagnostics are still in storage. They go within a few hours.";
    case "sockets":
      return "Couldn't close their open connections.";
    case "workflow_library":
      return "Workflows they shared can show on the public site for up to an hour.";
    case "analytics":
      return "Their email is still in PostHog.";
  }
}

/**
 * Deletes the account and its data with the shared account deletion, plus an
 * optional Discord ban. `confirmation` must be the name the page shows,
 * checked here so a stale or forged call can't skip it. Blocks while a Cloud
 * OBS container is up.
 */
export async function deleteUserAction(
  userId: string,
  options: { confirmation: string; banDiscord: boolean },
): Promise<ResultWithWarnings> {
  try {
    const ctx = await requireAdminContext();
    const parsed = deleteSchema.safeParse({ userId, ...options });
    if (!parsed.success) return failure(BAD_INPUT);
    return await logged(ctx.userId, "users.delete", { userId: parsed.data.userId }, () => deleteUser(ctx, parsed.data));
  } catch (error) {
    return failure(toActionError(error, "users.delete", "Couldn't delete their data. Try again?").error);
  }
}

async function deleteUser(ctx: AdminContext, options: z.infer<typeof deleteSchema>): Promise<ResultWithWarnings> {
  const { userId, banDiscord } = options;
  const { error: guardError, user } = await guardTarget(ctx, userId);
  if (guardError) return failure(guardError);
  // No profile is what a deletion that stopped at the sign-in account leaves
  // behind: there is no name to compare any more, only that account to remove.
  if (user && options.confirmation.trim() !== userDisplayName(user)) return failure("The name doesn't match.");

  const toWarnings = (steps: AccountDeletionStep[]) => steps.map((step) => deletionWarning(step, banDiscord));
  let result: DeleteAccountResult;
  try {
    result = await deleteUserAccount(userId, { actorUserId: ctx.userId, banDiscord });
  } catch (error) {
    // Anything else stopped before a step ran.
    if (!(error instanceof AccountDeletionStoppedError)) throw error;
    const signInLeft = error instanceof SignInAccountLeftError;
    reportError(error, signInLeft ? "users.delete-auth" : "users.delete", { userId });
    return {
      error: signInLeft
        ? "Their data is gone, but their sign-in account isn't. Press Delete account again before you leave this page."
        : "Couldn't delete their data. Their files, Cloud OBS and Twitch access may be gone already. Try again?",
      warnings: toWarnings(error.failedSteps),
    };
  }
  if (result.status === "skipped_active_obs") {
    return failure("They have a Cloud OBS instance running. Stop it on the OBS page first.");
  }
  if (result.status !== "deleted") return failure("User not found.");

  revalidatePath("/users");
  return { error: null, warnings: toWarnings(result.failedSteps) };
}
