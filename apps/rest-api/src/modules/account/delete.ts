import { DiscordApi } from "@repo/discord-api";
import { isInternalEmail, trackServer } from "@repo/posthog/server";
import { reportError } from "@repo/sentry";
import { supabase } from "@repo/supabase";
import { getDiscordUserIdForUser, getGuildSettings } from "@repo/supabase/queries/discord/discord";
import { getTicketAttachmentKeysByAuthor } from "@repo/supabase/queries/tickets/tickets";
import {
  deleteAccountData,
  getDiscordIntegrationByUserId,
  getTwitchIntegrationWithTokenByUserId,
  getTwitchUserIdByUserIdMaybe,
} from "@repo/supabase/queries/users/user";
import { TwitchApi } from "@repo/twitch-api";
import { r2 } from "@/lib/r2";
import { revokeAllUserSockets } from "@/lib/ws-server";
import { deleteUserDiagnostics } from "@/modules/live-diagnostics/storage";
import { liveEnv } from "@/modules/discord-live/target";

// Account deletion for rest-api: the app's DELETE /api/account and the
// EventSub user.authorization.revoke handler share the core steps below.
//
// Order: best-effort clean-ups that need the rows, the database delete, then
// the R2 files (only once the rows are really gone), then the auth user.

/** The parts of the signed-in Supabase user (c.var.user) deletion reads. */
export interface AccountUser {
  id: string;
  email?: string;
  created_at?: string;
  identities?: { provider: string; identity_data?: Record<string, unknown> }[];
}

/**
 * The R2 keys of the user's Discord ticket screenshots. Read before the
 * database delete: delete_*_data wipes the attachment list when it
 * anonymises the messages. Best-effort: empty on failure.
 */
export async function collectTicketAttachmentKeys(userId: string, where: string): Promise<string[]> {
  try {
    const discordUserId = await getDiscordUserIdForUser(supabase, userId);
    return discordUserId ? await getTicketAttachmentKeysByAuthor(supabase, discordUserId) : [];
  } catch (error) {
    reportError(error, `${where}: attachments`, { userId });
    return [];
  }
}

/**
 * delete_*_data can't reach R2 or Supabase storage: removes the ticket
 * screenshots found by collectTicketAttachmentKeys, the media library uploads
 * and the Live diagnostics bundles (their rows cascade away with the
 * account). Runs only after the database delete succeeded and is not awaited
 * by callers, so it never throws. The hourly asset reconciler and the
 * diagnostics retention job remove what is left behind.
 */
export async function purgeUserFiles(userId: string, attachmentKeys: string[], where: string): Promise<void> {
  try {
    await deleteUserDiagnostics(userId);
  } catch (error) {
    reportError(error, `${where}: live diagnostics`, { userId });
  }

  const storage = r2;
  if (!storage) {
    reportError(new Error("R2 not configured; user files kept"), `${where}: r2 files`, { userId });
    return;
  }

  try {
    await Promise.all(attachmentKeys.map((key) => storage.deleteObject(key)));
  } catch (error) {
    reportError(error, `${where}: attachments`, { userId });
  }

  try {
    await storage.deletePrefix(`assets/${userId}/`);
  } catch (error) {
    reportError(error, `${where}: media`, { userId });
  }
}

/**
 * Removes the auth user (which invalidates every session) and ends their
 * ws-server sockets. False when the user was already gone (a second,
 * concurrent delete). Throws any other auth error.
 */
export async function deleteAuthUser(userId: string): Promise<boolean> {
  const { error } = await supabase.auth.admin.deleteUser(userId);
  const alreadyGone = error?.status === 404 || error?.code === "user_not_found";
  if (error && !alreadyGone) throw error;
  await revokeAllUserSockets(userId);
  return !alreadyGone;
}

/**
 * The caller's Twitch user id, only from places the user cannot edit: the
 * Twitch identity GoTrue wrote, else their integration row. Never
 * user_metadata, which the user can rewrite to point at another streamer.
 */
export async function resolveBroadcasterId(user: AccountUser): Promise<string | null> {
  const twitch = user.identities?.find((identity) => identity.provider === "twitch");
  const fromIdentity = twitch?.identity_data?.provider_id ?? twitch?.identity_data?.sub;
  if (typeof fromIdentity === "string" && fromIdentity) return fromIdentity;
  return getTwitchUserIdByUserIdMaybe(supabase, user.id);
}

/** Revokes the Twitch token (when one is stored) and deletes the broadcaster's EventSub subscriptions. Never throws. */
async function cleanUpTwitch(userId: string, broadcasterId: string): Promise<void> {
  // Phone-only accounts never stored a token: nothing to revoke, nothing to
  // report. A failed read (error, null data) reads the same way.
  const { data: token } = await getTwitchIntegrationWithTokenByUserId(supabase, userId);
  if (token?.access_token_ciphertext != null) {
    try {
      await new TwitchApi(broadcasterId).auth.revokeUserToken();
    } catch (error) {
      // Usually an already expired token; deletion goes on.
      reportError(error, "account.delete: twitch token", { broadcasterId });
    }
  }

  // Twitch marks them authorization_revoked but keeps them, counting against the quota.
  try {
    const eventsub = new TwitchApi().eventsub;
    const { data: subscriptions } = await eventsub.getSubscriptions(broadcasterId);
    await Promise.all(subscriptions.map((sub) => eventsub.deleteSubscription(sub.id, broadcasterId)));
  } catch (error) {
    reportError(error, "account.delete: eventsub cleanup", { broadcasterId });
  }
}

/** Takes the Verified Member role off the user's Discord account while the link still exists. Never throws. */
export async function revokeVerifiedRole(userId: string, where: string): Promise<void> {
  const live = liveEnv();
  if (!live) return;
  try {
    const { data: integration } = await getDiscordIntegrationByUserId(supabase, userId);
    if (!integration?.discord_user_id) return;
    const settings = await getGuildSettings(supabase, live.guildId);
    if (!settings?.verified_role_id) return;
    await new DiscordApi({ botToken: live.botToken, guildId: live.guildId }).members.removeRole(
      integration.discord_user_id,
      settings.verified_role_id,
    );
  } catch (error) {
    reportError(error, `${where}: discord role`, { userId });
  }
}

export type DeleteAccountResult = { ok: true } | { ok: false; error: string };

/** The signed-in user deletes their own account, like the web's settings page. */
export async function deleteOwnAccount(user: AccountUser, request?: Pick<Request, "headers">): Promise<DeleteAccountResult> {
  const broadcasterId = await resolveBroadcasterId(user);
  if (broadcasterId) await cleanUpTwitch(user.id, broadcasterId);
  await revokeVerifiedRole(user.id, "account.delete");
  const attachmentKeys = await collectTicketAttachmentKeys(user.id, "account.delete");

  const { error: dataError } = await deleteAccountData(supabase, user.id);
  if (dataError) {
    reportError(dataError, "account.delete: data", { userId: user.id });
    return { ok: false, error: "Couldn't delete your account. Try again, or contact us if it keeps failing." };
  }

  // Not awaited: keeps the request short; it reports its own failures.
  void purgeUserFiles(user.id, attachmentKeys, "account.delete");

  let deleted: boolean;
  try {
    deleted = await deleteAuthUser(user.id);
  } catch (error) {
    reportError(error, "account.delete: auth user", { userId: user.id });
    return { ok: false, error: "Couldn't finish deleting your account. Try again, or contact us if it keeps failing." };
  }

  // A concurrent delete already finished and tracked it.
  if (deleted) {
    const createdAt = Date.parse(user.created_at ?? "");
    trackServer(
      user.id,
      "account_deleted",
      { account_age_days: Number.isFinite(createdAt) ? Math.floor((Date.now() - createdAt) / 86_400_000) : null },
      { internal: isInternalEmail(user.email), request },
    );
  }
  return { ok: true };
}
