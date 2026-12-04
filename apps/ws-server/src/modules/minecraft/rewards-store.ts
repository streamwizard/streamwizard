import { supabase, type Database } from "@repo/supabase";

// The server's channel-point rewards, their copies on each streamer's channel,
// and the streamers linked to the server (see
// 20261113150000_minecraft_channel_points.sql). Read and written with the
// service role; every query is scoped by server id, so a dev console that
// authenticated as one server can't reach another server's rows.

export type RewardRow = Database["public"]["Tables"]["minecraft_channel_point_rewards"]["Row"];
export type RewardInsert = Database["public"]["Tables"]["minecraft_channel_point_rewards"]["Insert"];
export type RewardUpdate = Database["public"]["Tables"]["minecraft_channel_point_rewards"]["Update"];

/** A reward's copy on one streamer's channel. */
export interface RewardInstance {
  rewardId: string;
  userId: string;
  twitchRewardId: string;
}

/** A linked player, with the Twitch account it belongs to. */
export interface PlayerLink {
  userId: string;
  serverId: string;
  playerUuid: string;
  playerName: string | null;
  twitchUserId: string;
  twitchLogin: string;
  /** null when the token's scopes were never synced. */
  twitchScopes: string[] | null;
  /** Say refunds, with the reason, in the streamer's Twitch chat. */
  announceRefunds: boolean;
  /** Announce each new pack of the rotation in the streamer's Twitch chat. */
  announcePacks: boolean;
}

export interface LinkSettings {
  announceRefunds?: boolean;
  announcePacks?: boolean;
}

function fail(what: string, error: { message: string }): never {
  throw new Error(`${what}: ${error.message}`);
}

const LINK_COLUMNS = "user_id, server_id, player_uuid, player_name, announce_refunds, announce_packs";
type LinkRow = { user_id: string; server_id: string; player_uuid: string; player_name: string | null; announce_refunds: boolean; announce_packs: boolean };

async function toLinks(rows: LinkRow[]): Promise<PlayerLink[]> {
  if (!rows.length) return [];
  const { data, error } = await supabase
    .from("integrations_twitch")
    .select("user_id, twitch_user_id, twitch_username, twitch_scopes")
    .in("user_id", rows.map((r) => r.user_id));
  if (error) fail("read integrations_twitch", error);
  const accounts = new Map((data ?? []).map((a) => [a.user_id, a]));
  return rows.flatMap((row) => {
    const account = accounts.get(row.user_id);
    if (!account?.twitch_user_id) return [];
    return [{
      userId: row.user_id,
      serverId: row.server_id,
      playerUuid: row.player_uuid,
      playerName: row.player_name,
      twitchUserId: account.twitch_user_id,
      twitchLogin: account.twitch_username ?? account.twitch_user_id,
      twitchScopes: account.twitch_scopes ?? null,
      announceRefunds: row.announce_refunds,
      announcePacks: row.announce_packs,
    }];
  });
}

function toInstance(row: { reward_id: string; user_id: string; twitch_reward_id: string }): RewardInstance {
  return { rewardId: row.reward_id, userId: row.user_id, twitchRewardId: row.twitch_reward_id };
}

export const rewardsStore = {
  // ── Streamers ──
  async links(serverId: string): Promise<PlayerLink[]> {
    const { data, error } = await supabase.from("minecraft_players").select(LINK_COLUMNS).eq("server_id", serverId).order("created_at");
    if (error) fail("read minecraft_players", error);
    return toLinks(data ?? []);
  },

  async linkByPlayer(serverId: string, playerUuid: string): Promise<PlayerLink | null> {
    const { data, error } = await supabase.from("minecraft_players").select(LINK_COLUMNS).eq("server_id", serverId).eq("player_uuid", playerUuid.toLowerCase());
    if (error) fail("read minecraft_players", error);
    return (await toLinks(data ?? []))[0] ?? null;
  },

  async linkByUser(serverId: string, userId: string): Promise<PlayerLink | null> {
    const { data, error } = await supabase.from("minecraft_players").select(LINK_COLUMNS).eq("server_id", serverId).eq("user_id", userId);
    if (error) fail("read minecraft_players", error);
    return (await toLinks(data ?? []))[0] ?? null;
  },

  async setLinkSettings(serverId: string, userId: string, settings: LinkSettings): Promise<void> {
    const patch = {
      ...(settings.announceRefunds !== undefined ? { announce_refunds: settings.announceRefunds } : {}),
      ...(settings.announcePacks !== undefined ? { announce_packs: settings.announcePacks } : {}),
    };
    if (!Object.keys(patch).length) return;
    const { error } = await supabase.from("minecraft_players").update(patch).eq("server_id", serverId).eq("user_id", userId);
    if (error) fail("update minecraft_players", error);
  },

  // ── Rewards ──
  async listRewards(serverId: string): Promise<RewardRow[]> {
    const { data, error } = await supabase
      .from("minecraft_channel_point_rewards")
      .select("*")
      .eq("server_id", serverId)
      .order("created_at", { ascending: true });
    if (error) fail("read minecraft_channel_point_rewards", error);
    return data ?? [];
  },

  async reward(serverId: string, id: string): Promise<RewardRow | null> {
    const { data, error } = await supabase.from("minecraft_channel_point_rewards").select("*").eq("server_id", serverId).eq("id", id).maybeSingle();
    if (error) fail("read minecraft_channel_point_rewards", error);
    return data;
  },

  async insertReward(row: RewardInsert): Promise<RewardRow> {
    const { data, error } = await supabase.from("minecraft_channel_point_rewards").insert(row).select("*").single();
    if (error) fail("insert minecraft_channel_point_rewards", error);
    return data;
  },

  async updateReward(serverId: string, id: string, patch: RewardUpdate): Promise<RewardRow> {
    const { data, error } = await supabase.from("minecraft_channel_point_rewards").update(patch).eq("server_id", serverId).eq("id", id).select("*").single();
    if (error) fail("update minecraft_channel_point_rewards", error);
    return data;
  },

  async deleteReward(serverId: string, id: string): Promise<void> {
    const { error } = await supabase.from("minecraft_channel_point_rewards").delete().eq("server_id", serverId).eq("id", id);
    if (error) fail("delete minecraft_channel_point_rewards", error);
  },

  // ── Copies on the streamers' channels ──
  /** Every copy of the server's rewards. */
  async instances(serverId: string): Promise<RewardInstance[]> {
    const { data, error } = await supabase
      .from("minecraft_channel_point_reward_instances")
      .select("reward_id, user_id, twitch_reward_id, minecraft_channel_point_rewards!inner(server_id)")
      .eq("minecraft_channel_point_rewards.server_id", serverId);
    if (error) fail("read minecraft_channel_point_reward_instances", error);
    return (data ?? []).map(toInstance);
  },

  /** The reward behind a Twitch reward id, and whose channel the copy is on. */
  async instanceByTwitchId(twitchRewardId: string): Promise<{ instance: RewardInstance; reward: RewardRow } | null> {
    const { data, error } = await supabase
      .from("minecraft_channel_point_reward_instances")
      .select("reward_id, user_id, twitch_reward_id, minecraft_channel_point_rewards!inner(*)")
      .eq("twitch_reward_id", twitchRewardId)
      .maybeSingle();
    if (error) fail("read minecraft_channel_point_reward_instances", error);
    if (!data) return null;
    return { instance: toInstance(data), reward: data.minecraft_channel_point_rewards as RewardRow };
  },

  async setInstance(rewardId: string, userId: string, twitchRewardId: string): Promise<void> {
    const { error } = await supabase
      .from("minecraft_channel_point_reward_instances")
      .upsert({ reward_id: rewardId, user_id: userId, twitch_reward_id: twitchRewardId }, { onConflict: "reward_id,user_id" });
    if (error) fail("upsert minecraft_channel_point_reward_instances", error);
  },

  async deleteInstance(rewardId: string, userId: string): Promise<void> {
    const { error } = await supabase.from("minecraft_channel_point_reward_instances").delete().eq("reward_id", rewardId).eq("user_id", userId);
    if (error) fail("delete minecraft_channel_point_reward_instances", error);
  },
};

export type RewardsStore = typeof rewardsStore;
