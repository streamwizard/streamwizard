import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types/supabase";
import { toTwitchLink } from "../../lib/twitch-link";

type DBClient = SupabaseClient<Database>;

// One place that reads "who is this user" across users, integrations_twitch
// and integrations_discord. Every other shape (platform event identity, public
// Twitch profile, display profile, linked account) is a pure mapper over it,
// so the rules live once. The SQL twin is platform_event_identity(uuid).

export interface UserIdentity {
  userId: string;
  /** users.name. Falls back to the email at signup, so check before showing it. */
  name: string;
  email: string | null;
  /** users.avatar_url, the non-Twitch fallback. */
  avatarUrl: string | null;
  twitch: {
    userId: string;
    username: string;
    profileImageUrl: string | null;
    broadcasterType: string | null;
  } | null;
  discord: {
    userId: string;
    username: string | null;
  } | null;
}

export type IdentityLookup = { userId: string } | { discordUserId: string } | { twitchUserId: string };

const USER_COLUMNS = "id, name, email, avatar_url";
const TWITCH_COLUMNS = "user_id, twitch_user_id, twitch_username, profile_image_url, broadcaster_type";
const DISCORD_COLUMNS = "user_id, discord_user_id, discord_username";

type Row<T extends keyof Database["public"]["Tables"]> = Database["public"]["Tables"][T]["Row"];

function toUserIdentity(
  user: Pick<Row<"users">, "id" | "name" | "email" | "avatar_url">,
  twitch: Parameters<typeof toTwitchLink>[0] | null,
  discord: Pick<Row<"integrations_discord">, "discord_user_id" | "discord_username"> | null,
): UserIdentity {
  return {
    userId: user.id,
    name: user.name,
    email: user.email,
    avatarUrl: user.avatar_url,
    twitch: twitch ? toTwitchLink(twitch) : null,
    discord: discord ? { userId: discord.discord_user_id, username: discord.discord_username } : null,
  };
}

async function resolveUserId(client: DBClient, by: IdentityLookup): Promise<string | null> {
  if ("userId" in by) return by.userId;
  if ("discordUserId" in by) {
    const { data, error } = await client
      .from("integrations_discord")
      .select("user_id")
      .eq("discord_user_id", by.discordUserId)
      .maybeSingle();
    if (error) throw error;
    return data?.user_id ?? null;
  }
  const { data, error } = await client
    .from("integrations_twitch")
    .select("user_id")
    .eq("twitch_user_id", by.twitchUserId)
    .maybeSingle();
  if (error) throw error;
  return data?.user_id ?? null;
}

/**
 * The user behind a StreamWizard, Discord or Twitch id, or null when nothing
 * matches. Never returns tokens.
 */
export async function getUserIdentity(client: DBClient, by: IdentityLookup): Promise<UserIdentity | null> {
  const userId = await resolveUserId(client, by);
  if (!userId) return null;

  const [user, twitch, discord] = await Promise.all([
    client.from("users").select(USER_COLUMNS).eq("id", userId).maybeSingle(),
    client.from("integrations_twitch").select(TWITCH_COLUMNS).eq("user_id", userId).maybeSingle(),
    client.from("integrations_discord").select(DISCORD_COLUMNS).eq("user_id", userId).maybeSingle(),
  ]);
  if (user.error) throw user.error;
  if (twitch.error) throw twitch.error;
  if (discord.error) throw discord.error;
  if (!user.data) return null;
  return toUserIdentity(user.data, twitch.data, discord.data);
}

/** The same for several StreamWizard users at once, by user id. Someone who doesn't exist is left out. */
export async function getUserIdentities(client: DBClient, userIds: string[]): Promise<Map<string, UserIdentity>> {
  const ids = [...new Set(userIds)];
  if (ids.length === 0) return new Map();
  const [users, twitch, discord] = await Promise.all([
    client.from("users").select(USER_COLUMNS).in("id", ids),
    client.from("integrations_twitch").select(TWITCH_COLUMNS).in("user_id", ids),
    client.from("integrations_discord").select(DISCORD_COLUMNS).in("user_id", ids),
  ]);
  if (users.error) throw users.error;
  if (twitch.error) throw twitch.error;
  if (discord.error) throw discord.error;
  const twitchByUser = new Map(twitch.data.map((row) => [row.user_id, row]));
  const discordByUser = new Map(discord.data.map((row) => [row.user_id, row]));
  return new Map(
    users.data.map((user) => [
      user.id,
      toUserIdentity(user, twitchByUser.get(user.id) ?? null, discordByUser.get(user.id) ?? null),
    ]),
  );
}

// ── Mappers ─────────────────────────────────────────────────────────────────

/** Twitch profile picture first, then the StreamWizard avatar. */
export function identityAvatarUrl(identity: UserIdentity): string | null {
  return identity.twitch?.profileImageUrl ?? identity.avatarUrl ?? null;
}

/**
 * A name safe to show without Twitch: users.name unless it's the email
 * fallback. Same rule as platform_event_identity in SQL.
 */
export function identityDisplayName(identity: UserIdentity): string | null {
  if (identity.twitch) return null;
  const name = identity.name?.trim();
  return name && !name.includes("@") ? name : null;
}
