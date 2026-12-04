import { checkRewardTemplate, rewardConfigSchema, twitchRewardBody, type RewardConfig } from "@repo/schemas/minecraft/rewards";
import type { CustomRewardInput, HelixCustomReward, RedemptionSettleStatus } from "@repo/twitch-api";
import { z } from "zod";
import type { LinkSettings, PlayerLink, RewardInstance, RewardRow, RewardsStore } from "./rewards-store";

// A Minecraft server's channel-point rewards: kept in the database once per
// server and copied onto the channel of every streamer linked to it. A copy is
// made when the reward first goes into rotation; "in rotation" is each copy's
// is_enabled, so taking a reward out hides it everywhere but keeps the copies
// (and their stats) for next time.
//
// Our state wins: a push sets every copy to what the database says, and makes
// a copy again when a streamer deleted it on Twitch. Sync pushes everything,
// which also gives a newly linked streamer the rewards that are live.

export const MANAGE_REDEMPTIONS_SCOPE = "channel:manage:redemptions";

/** The calls we make on a broadcaster's behalf. TwitchChannelPointsClient fits. */
export interface ChannelPointsApi {
  getManageableRewards(): Promise<HelixCustomReward[]>;
  createReward(input: CustomRewardInput): Promise<HelixCustomReward>;
  updateReward(rewardId: string, input: Partial<CustomRewardInput>): Promise<HelixCustomReward>;
  deleteReward(rewardId: string): Promise<void>;
  settleRedemption(rewardId: string, redemptionId: string, status: RedemptionSettleStatus): Promise<void>;
}
export type ChannelPointsApiFactory = (broadcasterId: string) => ChannelPointsApi;

/** A message for the person at the console, not a bug. */
export class RewardError extends Error {}

/** Twitch's own message and status from an axios error, or the error's text. */
export function describeTwitchError(err: unknown): { status?: number; message: string } {
  const response = (err as { response?: { status?: number; data?: { message?: unknown } } })?.response;
  if (response) {
    const message = typeof response.data?.message === "string" ? response.data.message : `HTTP ${response.status}`;
    return { status: response.status, message };
  }
  return { message: err instanceof Error ? err.message : String(err) };
}

export function canManageRewards(link: PlayerLink): boolean {
  // An unsynced token (null) may still hold it; let Twitch say no.
  return link.twitchScopes === null || link.twitchScopes.includes(MANAGE_REDEMPTIONS_SCOPE);
}

/** The config part of a row, as the console edits it. */
export function rowConfig(row: RewardRow): RewardConfig {
  return {
    title: row.title,
    cost: row.cost,
    prompt: row.prompt,
    background_color: row.background_color,
    is_user_input_required: row.is_user_input_required,
    is_max_per_stream_enabled: row.is_max_per_stream_enabled,
    max_per_stream: row.max_per_stream,
    is_max_per_user_per_stream_enabled: row.is_max_per_user_per_stream_enabled,
    max_per_user_per_stream: row.max_per_user_per_stream,
    is_global_cooldown_enabled: row.is_global_cooldown_enabled,
    global_cooldown_seconds: row.global_cooldown_seconds,
    should_redemptions_skip_request_queue: row.should_redemptions_skip_request_queue,
    action: row.action as RewardConfig["action"],
    metadata_template: (row.metadata_template ?? {}) as Record<string, unknown>,
  };
}

function parseConfig(input: unknown): RewardConfig {
  const parsed = rewardConfigSchema.safeParse(input);
  if (!parsed.success) throw new RewardError(z.prettifyError(parsed.error));
  const templateProblem = checkRewardTemplate(parsed.data);
  if (templateProblem) throw new RewardError(`The settings don't fit ${parsed.data.action}:\n${templateProblem}`);
  return parsed.data;
}

function friendlyDbError(err: unknown): never {
  const text = err instanceof Error ? err.message : String(err);
  if (text.includes("minecraft_channel_point_rewards_server_title_key")) throw new RewardError("Another reward already has this title.");
  throw err;
}

/**
 * Whether a reward is live on one streamer's channel, when the rotation decides
 * that per channel; undefined: the row's in_rotation decides (rewards in no pack).
 */
export type LiveFn = (rewardId: string, userId: string) => boolean | undefined;

export interface RewardResult {
  reward: RewardRow;
  /** Channels where Twitch refused or failed, as "login: message". The database change went through. */
  errors: string[];
}

export function createRewardsService(deps: {
  store: RewardsStore;
  twitch: ChannelPointsApiFactory;
  log: (message: string) => void;
  /** Whether the player is in their rift, where their copies stay paused (see rift-pause.ts). */
  paused?: (serverId: string, playerUuid: string) => boolean;
  /** Which channels have which pack rewards live (see rotation.ts); without it, in_rotation counts for every channel. */
  live?: (serverId: string) => Promise<LiveFn | null>;
}) {
  const { store, twitch } = deps;

  /**
   * Makes every streamer's copy match the row: updated where it exists, made
   * where the reward is live on that channel and it lacks it (or deleted it).
   */
  async function push(serverId: string, row: RewardRow, links?: PlayerLink[], instances?: RewardInstance[], live?: LiveFn | null): Promise<string[]> {
    const streamers = links ?? (await store.links(serverId));
    const copies = (instances ?? (await store.instances(serverId))).filter((i) => i.rewardId === row.id);
    const liveOn = live === undefined ? await deps.live?.(serverId) : live;
    const errors: string[] = [];
    for (const link of streamers) {
      const copy = copies.find((c) => c.userId === link.userId);
      const enabled = liveOn?.(row.id, link.userId) ?? row.in_rotation;
      if (!copy && !enabled) continue;
      if (!canManageRewards(link)) {
        errors.push(`${link.twitchLogin}: Twitch permission missing (${MANAGE_REDEMPTIONS_SCOPE})`);
        continue;
      }
      const client = twitch(link.twitchUserId);
      const body = { ...twitchRewardBody(rowConfig(row), enabled), is_paused: deps.paused?.(serverId, link.playerUuid) ?? false };
      try {
        if (copy) {
          try {
            await client.updateReward(copy.twitchRewardId, body);
            continue;
          } catch (err) {
            if (describeTwitchError(err).status !== 404) throw err;
            // Deleted on Twitch: forget it, and make it again if it should be live.
            await store.deleteInstance(row.id, link.userId);
            if (!enabled) continue;
          }
        }
        const created = await client.createReward(body);
        await store.setInstance(row.id, link.userId, created.id);
      } catch (err) {
        const { message } = describeTwitchError(err);
        deps.log(`[minecraft] twitch reward sync failed reward=${row.id} channel=${link.twitchLogin}: ${message}`);
        errors.push(`${link.twitchLogin}: ${message}`);
      }
    }
    return errors;
  }

  return {
    /** The streamers linked to this server. */
    streamers(serverId: string): Promise<PlayerLink[]> {
      return store.links(serverId);
    },

    /** The server's rewards and where each one has a copy. */
    async list(serverId: string) {
      const [rewards, instances, streamers] = await Promise.all([store.listRewards(serverId), store.instances(serverId), store.links(serverId)]);
      return { rewards, instances, streamers };
    },

    /** Creates (id null) or updates a reward; one with copies is updated on every channel. */
    async save(serverId: string, id: string | null, input: unknown): Promise<RewardResult> {
      const config = parseConfig(input);
      const fields = { ...config, title: config.title.trim(), metadata_template: config.metadata_template as RewardRow["metadata_template"] };
      if (!id) {
        const reward = await store.insertReward({ ...fields, server_id: serverId, in_rotation: false }).catch(friendlyDbError);
        return { reward, errors: [] };
      }
      if (!(await store.reward(serverId, id))) throw new RewardError("That reward doesn't exist any more.");
      const reward = await store.updateReward(serverId, id, fields).catch(friendlyDbError);
      return { reward, errors: await push(serverId, reward) };
    },

    /**
     * In rotation: live on every channel. Out: still there, but hidden. A pack
     * reward follows the rotation per channel instead (`live`, or the rotation's
     * current state); in_rotation then says it's live on at least one.
     */
    async setRotation(serverId: string, id: string, inRotation: boolean, live?: LiveFn | null): Promise<RewardResult> {
      if (!(await store.reward(serverId, id))) throw new RewardError("That reward doesn't exist any more.");
      const reward = await store.updateReward(serverId, id, { in_rotation: inRotation });
      return { reward, errors: await push(serverId, reward, undefined, undefined, live) };
    },

    /** Deletes the reward and its copy on every channel. Kept when a copy can't be removed. */
    async remove(serverId: string, id: string): Promise<{ errors: string[] }> {
      const row = await store.reward(serverId, id);
      if (!row) return { errors: [] };
      const links = await store.links(serverId);
      const errors: string[] = [];
      for (const copy of (await store.instances(serverId)).filter((i) => i.rewardId === id)) {
        const link = links.find((l) => l.userId === copy.userId);
        if (!link) continue;
        try {
          await twitch(link.twitchUserId).deleteReward(copy.twitchRewardId);
          await store.deleteInstance(id, copy.userId);
        } catch (err) {
          const { status, message } = describeTwitchError(err);
          if (status === 404) await store.deleteInstance(id, copy.userId);
          else errors.push(`${link.twitchLogin}: ${message}`);
        }
      }
      // A copy we couldn't delete keeps the row, so it isn't orphaned on Twitch.
      if (!errors.length) await store.deleteReward(serverId, id);
      return { errors };
    },

    /** Pushes every reward to every channel: copies for new streamers, fixes for drifted ones. */
    async sync(serverId: string): Promise<{ errors: string[] }> {
      const [rewards, links, instances, live] = await Promise.all([store.listRewards(serverId), store.links(serverId), store.instances(serverId), deps.live?.(serverId) ?? null]);
      const errors: string[] = [];
      for (const row of rewards) {
        errors.push(...(await push(serverId, row, links, instances, live)).map((e) => `${row.title} · ${e}`));
      }
      return { errors };
    },

    /** What the bot says in a streamer's Twitch chat: refunds, new packs. */
    async setLinkSettings(serverId: string, userId: string, settings: LinkSettings): Promise<PlayerLink> {
      if (!(await store.linkByUser(serverId, userId))) throw new RewardError("That account has no player linked on this server.");
      await store.setLinkSettings(serverId, userId, settings);
      return (await store.linkByUser(serverId, userId))!;
    },
  };
}

export type RewardsService = ReturnType<typeof createRewardsService>;
