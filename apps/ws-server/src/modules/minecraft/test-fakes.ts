import type { HelixCustomReward } from "@repo/twitch-api";
import type { ChannelPointsApi } from "./rewards";
import type { PlayerLink, RewardInstance, RewardRow, RewardsStore } from "./rewards-store";

// In-memory stand-ins for the database and Twitch, shared by the minecraft
// module's tests.

export const TS = "2026-11-13T09:41:07.123Z";

export const JOCHEM: PlayerLink = {
  userId: "453cf269-b7be-4b79-8032-a907d923340d",
  serverId: "smp",
  playerUuid: "82e95e4f-1bb4-4d84-93be-c94d73151661",
  playerName: "Jochemwhite_",
  twitchUserId: "122604941",
  twitchLogin: "jochemwhite",
  twitchScopes: ["channel:manage:redemptions"],
  announceRefunds: false,
  announcePacks: true,
};

export const GUEST: PlayerLink = {
  userId: "18eceb02-a8da-48e0-8187-2db4377c5712",
  serverId: "smp",
  playerUuid: "853c80ef-3c37-49fd-aa49-938b674adae6",
  playerName: "jeb_",
  twitchUserId: "1116785255",
  twitchLogin: "penetreermeneer",
  twitchScopes: ["channel:manage:redemptions"],
  announceRefunds: false,
  announcePacks: true,
};

export const CONFIG = {
  title: "Supernova",
  cost: 5000,
  prompt: "A rocket falls on the streamer.",
  background_color: "#E74C3C",
  is_user_input_required: false,
  is_max_per_stream_enabled: false,
  max_per_stream: 1,
  is_max_per_user_per_stream_enabled: false,
  max_per_user_per_stream: 1,
  is_global_cooldown_enabled: true,
  global_cooldown_seconds: 300,
  should_redemptions_skip_request_queue: false,
  action: "disaster.supernova",
  metadata_template: { level: 2 },
};

export function memoryStore(links: PlayerLink[] = [JOCHEM]) {
  const rows = new Map<string, RewardRow>();
  const instances: RewardInstance[] = [];
  let n = 0;
  const store: RewardsStore = {
    links: async () => links,
    linkByPlayer: async (_s, uuid) => links.find((l) => l.playerUuid === uuid.toLowerCase()) ?? null,
    linkByUser: async (_s, userId) => links.find((l) => l.userId === userId) ?? null,
    setLinkSettings: async () => {},
    listRewards: async () => [...rows.values()],
    reward: async (_s, id) => rows.get(id) ?? null,
    insertReward: async (row) => {
      const full = { id: `00000000-0000-4000-8000-00000000000${++n}`, created_at: TS, updated_at: TS, in_rotation: false, prompt: "", ...row } as RewardRow;
      rows.set(full.id, full);
      return full;
    },
    updateReward: async (_s, id, patch) => {
      const next = { ...rows.get(id)!, ...patch } as RewardRow;
      rows.set(id, next);
      return next;
    },
    deleteReward: async (_s, id) => {
      rows.delete(id);
    },
    instances: async () => [...instances],
    instanceByTwitchId: async (twitchId) => {
      const instance = instances.find((i) => i.twitchRewardId === twitchId);
      return instance ? { instance, reward: rows.get(instance.rewardId)! } : null;
    },
    setInstance: async (rewardId, userId, twitchRewardId) => {
      const i = instances.findIndex((x) => x.rewardId === rewardId && x.userId === userId);
      if (i >= 0) instances.splice(i, 1);
      instances.push({ rewardId, userId, twitchRewardId });
    },
    deleteInstance: async (rewardId, userId) => {
      const i = instances.findIndex((x) => x.rewardId === rewardId && x.userId === userId);
      if (i >= 0) instances.splice(i, 1);
    },
  };
  return { store, rows, instances };
}

/** One fake Twitch for every channel; calls are logged as "channel action ...". */
export function fakeTwitch() {
  const calls: string[] = [];
  const live = new Map<string, HelixCustomReward & { channel: string }>();
  let n = 0;
  const api = (channel: string): ChannelPointsApi => ({
    getManageableRewards: async () => [...live.values()].filter((r) => r.channel === channel),
    createReward: async (input) => {
      calls.push(`${channel} create ${input.title} enabled=${input.is_enabled}`);
      const reward = { id: `tw-${++n}`, is_enabled: input.is_enabled ?? true, title: input.title, channel } as HelixCustomReward & { channel: string };
      live.set(reward.id, reward);
      return reward;
    },
    updateReward: async (id, input) => {
      calls.push(`${channel} update ${id} enabled=${input.is_enabled}${input.is_paused !== undefined ? ` paused=${input.is_paused}` : ""}`);
      const reward = live.get(id);
      if (!reward) throw Object.assign(new Error("404"), { response: { status: 404, data: { message: "Not Found" } } });
      if (input.is_enabled !== undefined) reward.is_enabled = input.is_enabled;
      return reward;
    },
    deleteReward: async (id) => {
      calls.push(`${channel} delete ${id}`);
      live.delete(id);
    },
    settleRedemption: async (rewardId, redemptionId, status) => {
      calls.push(`${channel} settle ${rewardId} ${redemptionId} ${status}`);
    },
  });
  return { api, calls, live };
}
