import { DiscordApi } from "@repo/discord-api";
import { trackServer } from "@repo/posthog/server";
import { reportError } from "@repo/sentry";
import { supabase } from "@repo/supabase";
import { getDiscordUserIdForUser, getGuildSettings } from "@repo/supabase/queries/discord/discord";
import { deleteTicketAttachments } from "@repo/supabase/queries/tickets/tickets";
import {
  deleteAccountData,
  getDiscordIntegrationByUserId,
  getTwitchUserIdByUserIdMaybe,
} from "@repo/supabase/queries/users/user";
import { TwitchApi } from "@repo/twitch-api";
import { r2 } from "@/lib/r2";
import { revokeAllUserSockets } from "@/lib/ws-server";
import { liveEnv } from "@/modules/discord-live/target";

// Account deletion for rest-api: the app's DELETE /api/account and the
// EventSub user.authorization.revoke handler share the core steps below.

/** The parts of the signed-in Supabase user (c.var.user) deletion reads. */
export interface AccountUser {
  id: string;
  created_at?: string;
  identities?: { provider: string; identity_data?: Record<string, unknown> }[];
}

/**
 * delete_user_data can't reach R2, so the user's files go first: Discord
 * ticket screenshots (it only anonymises the messages) and media library
 * uploads (their rows cascade away with the account). Best-effort: a failure
 * here must not stop the deletion. The hourly asset reconciler removes media
 * left behind.
 */
export async function purgeUserFiles(userId: string, where: string): Promise<void> {
  const storage = r2;
  if (!storage) {
    reportError(new Error("R2 not configured; user files kept"), `${where}: r2 files`, { userId });
    return;
  }

  try {
    const discordUserId = await getDiscordUserIdForUser(supabase, userId);
    if (discordUserId) await deleteTicketAttachments(supabase, discordUserId, (key) => storage.deleteObject(key));
  } catch (error) {
    reportError(error, `${where}: attachments`, { userId });
  }

  try {
    await storage.deletePrefix(`assets/${userId}/`);
  } catch (error) {
    reportError(error, `${where}: media`, { userId });
  }
}

/** Removes the auth user (which invalidates every session) and ends their ws-server sockets. Throws the auth error. */
export async function deleteAuthUser(userId: string): Promise<void> {
  const { error } = await supabase.auth.admin.deleteUser(userId);
  if (error) throw error;
  await revokeAllUserSockets(userId);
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

/** Revokes the Twitch token and deletes the broadcaster's EventSub subscriptions. Never throws. */
async function cleanUpTwitch(broadcasterId: string): Promise<void> {
  try {
    await new TwitchApi(broadcasterId).auth.revokeUserToken();
  } catch (error) {
    // Usually an already expired token; deletion goes on.
    reportError(error, "account.delete: twitch token", { broadcasterId });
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
async function revokeVerifiedRole(userId: string): Promise<void> {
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
    reportError(error, "account.delete: discord role", { userId });
  }
}

export type DeleteAccountResult = { ok: true } | { ok: false; error: string };

/** The signed-in user deletes their own account, like the web's settings page. */
export async function deleteOwnAccount(user: AccountUser): Promise<DeleteAccountResult> {
  const broadcasterId = await resolveBroadcasterId(user);
  if (broadcasterId) await cleanUpTwitch(broadcasterId);
  await revokeVerifiedRole(user.id);
  await purgeUserFiles(user.id, "account.delete");

  const { error: dataError } = await deleteAccountData(supabase, user.id);
  if (dataError) {
    reportError(dataError, "account.delete: data", { userId: user.id });
    return { ok: false, error: "Couldn't delete your account. Try again, or contact us if it keeps failing." };
  }

  try {
    await deleteAuthUser(user.id);
  } catch (error) {
    reportError(error, "account.delete: auth user", { userId: user.id });
    return { ok: false, error: "Couldn't finish deleting your account. Try again, or contact us if it keeps failing." };
  }

  const createdAt = Date.parse(user.created_at ?? "");
  trackServer(user.id, "account_deleted", {
    account_age_days: Number.isFinite(createdAt) ? Math.floor((Date.now() - createdAt) / 86_400_000) : null,
  });
  return { ok: true };
}
