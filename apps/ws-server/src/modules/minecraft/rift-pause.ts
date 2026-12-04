import type { MinecraftBridge } from "./bridge";
import { canManageRewards, describeTwitchError, type ChannelPointsApiFactory } from "./rewards";
import type { RewardsStore } from "./rewards-store";

// A streamer's reward copies are paused on Twitch (is_paused: still listed,
// greyed out) whenever a redeem could only bounce: the bridge refuses (and so
// refunds) every trigger while the streamer is in their rift (their hideout
// from redeems), not in Minecraft, or the Minecraft server is offline. So
// viewers don't spend points on that, the copies are paused then and
// unpaused once the streamer is back in the game and out of the rift. Other
// streamers on the server aren't affected, and whether a reward is in
// rotation (is_enabled) is left alone.
//
// Each player's copies are only touched when their state changes from what
// was last put on Twitch, one change at a time per player, so a quick quit
// and rejoin end in the right state without extra calls.

/** Why a streamer's copies are paused, or "live" when they aren't. */
export type PauseReason = "rift" | "offline" | "server_offline" | "live";

/** What the dev console hears about a pause or unpause. */
export interface RiftPauseEvent {
  serverId: string;
  at: string;
  playerName: string;
  paused: boolean;
  reason: PauseReason;
  /** Rewards changed on Twitch. */
  count: number;
  errors: string[];
}

export function createRiftPause(deps: {
  bridge: MinecraftBridge;
  store: Pick<RewardsStore, "links" | "linkByPlayer" | "listRewards" | "instances">;
  twitch: ChannelPointsApiFactory;
  log: (message: string) => void;
}) {
  const listeners = new Set<(event: RiftPauseEvent) => void>();
  // One update per player at a time, in arrival order.
  const queues = new Map<string, Promise<void>>();
  // What was last put on Twitch per player ("server:uuid"); unknown until the first update.
  const applied = new Map<string, boolean>();

  function reasonFor(serverId: string, playerUuid: string): PauseReason {
    const uuid = playerUuid.toLowerCase();
    const state = deps.bridge.state(serverId);
    if (!deps.bridge.connected(serverId) || !state?.ready) return "server_offline";
    if (!state.online.has(uuid)) return "offline";
    if (state.inRift.has(uuid)) return "rift";
    return "live";
  }

  async function apply(serverId: string, playerUuid: string, fallbackName: string): Promise<void> {
    const key = `${serverId}:${playerUuid}`;
    // Read now, not when queued: the latest state wins.
    const reason = reasonFor(serverId, playerUuid);
    const paused = reason !== "live";
    if (applied.get(key) === paused) return;
    const link = await deps.store.linkByPlayer(serverId, playerUuid);
    if (!link || !canManageRewards(link)) return;
    const copies = (await deps.store.instances(serverId)).filter((i) => i.userId === link.userId);
    if (!copies.length) {
      applied.set(key, paused);
      return;
    }
    const titles = new Map((await deps.store.listRewards(serverId)).map((r) => [r.id, r.title]));
    const client = deps.twitch(link.twitchUserId);
    const errors: string[] = [];
    let count = 0;
    for (const copy of copies) {
      try {
        await client.updateReward(copy.twitchRewardId, { is_paused: paused });
        count++;
      } catch (err) {
        errors.push(`${titles.get(copy.rewardId) ?? copy.rewardId}: ${describeTwitchError(err).message}`);
      }
    }
    // A failed copy is tried again on the next change.
    if (!errors.length) applied.set(key, paused);
    else applied.delete(key);
    const playerName = link.playerName ?? fallbackName;
    deps.log(`[minecraft] ${paused ? "paused" : "unpaused"} ${count} reward(s) (${reason}) server=${serverId} player=${playerName}${errors.length ? ` errors=${errors.length}` : ""}`);
    const event: RiftPauseEvent = { serverId, at: new Date().toISOString(), playerName, paused, reason, count, errors };
    for (const listener of listeners) {
      try {
        listener(event);
      } catch {
        // A listener is a dev console.
      }
    }
  }

  function queue(serverId: string, playerUuid: string, name: string): void {
    const uuid = playerUuid.toLowerCase();
    const key = `${serverId}:${uuid}`;
    const previous = queues.get(key) ?? Promise.resolve();
    const next = previous
      .then(() => apply(serverId, uuid, name))
      .catch((err) => deps.log(`[minecraft] reward pause failed: ${err instanceof Error ? err.message : String(err)}`));
    queues.set(key, next);
    void next.finally(() => {
      if (queues.get(key) === next) queues.delete(key);
    });
  }

  /** Every linked streamer of the server: on hello (who's on) and disconnect (nobody is). */
  function queueAll(serverId: string): void {
    void deps.store
      .links(serverId)
      .then((links) => {
        for (const link of links) queue(serverId, link.playerUuid, link.playerName ?? link.playerUuid);
      })
      .catch((err) => deps.log(`[minecraft] reward pause failed: ${err instanceof Error ? err.message : String(err)}`));
  }

  // Taps run before the bridge applies a message; the queued update runs after, on the new state.
  deps.bridge.tap((event) => {
    if (event.kind === "disconnect") return queueAll(event.serverId);
    if (event.kind !== "in" || !/"(hello|player\.join|player\.quit|rift\.enter|rift\.exit)"/.test(event.raw)) return;
    let msg: { type?: unknown; player?: { uuid?: unknown; name?: unknown } };
    try {
      msg = JSON.parse(event.raw);
    } catch {
      return;
    }
    if (msg.type === "hello") return queueAll(event.serverId);
    if (msg.type !== "player.join" && msg.type !== "player.quit" && msg.type !== "rift.enter" && msg.type !== "rift.exit") return;
    const uuid = typeof msg.player?.uuid === "string" ? msg.player.uuid : null;
    if (!uuid) return;
    queue(event.serverId, uuid, typeof msg.player?.name === "string" ? msg.player.name : uuid);
  });

  return {
    /** Whether a player's copies should be paused right now, so a reward put on Twitch starts that way. */
    paused(serverId: string, playerUuid: string): boolean {
      return reasonFor(serverId, playerUuid) !== "live";
    },

    listen(listener: (event: RiftPauseEvent) => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export type RiftPause = ReturnType<typeof createRiftPause>;
