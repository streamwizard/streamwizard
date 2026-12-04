import type { Assignment, Pack, PacksStore, RotationState } from "./packs-store";
import { describeTwitchError, RewardError, type LiveFn, type RewardsService } from "./rewards";
import type { PlayerLink, RewardsStore } from "./rewards-store";

// Rotating packs of a server's channel-point rewards, per streamer. A running
// rotation gives every linked streamer their own pack, picked at random: no
// two streamers have the same pack at the same time (while there are enough
// packs) and nobody gets the pack they just had. Each pack is live on that
// channel for its duration, then that channel gets a new one. Only the pack's
// rewards are live on the channel; rewards in no pack are left alone. The
// state is in the database and a timer (tick) advances it, so a restart
// resumes and a pack that ran over while we were down is simply switched on
// the next tick.
//
// One ws-server instance should run the timer: two would both switch.

export const PACK_LIMITS = { name: 60, minMinutes: 1, maxMinutes: 1440 } as const;

/** The announcement for a pack going live: just that there's something new, not what. */
export const NEW_PACK_ANNOUNCEMENT = "New channel point rewards are live! Check them out.";

/** Posts a Twitch chat announcement on a channel. TwitchChatClient fits (Send Chat Announcement, broadcaster's token). */
export type AnnouncerFactory = (broadcasterId: string) => { sendAnnouncement(message: string): Promise<unknown> };

/** One streamer's pack as the console shows it. */
export interface ChannelView {
  user_id: string;
  twitch_login: string;
  pack_id: string | null;
  started_at: string | null;
  /** When this channel's pack ends, if running. */
  ends_at: string | null;
}

/** The rotation as the console shows it. */
export interface RotationView {
  running: boolean;
  channels: ChannelView[];
  /** The soonest switch on any channel, if running. */
  ends_at: string | null;
}

export interface RotationEvent {
  serverId: string;
  at: string;
  kind: "started" | "switched" | "stopped" | "updated";
  /** Who got which pack, as `login="pack"` (for the log). */
  packName?: string;
  /** The channels that got a new pack. */
  picks?: { login: string; pack: string }[];
  /** Rewards switched on or off, counted per channel. */
  changed: number;
  errors: string[];
  /** Channels the new pack was announced on. */
  announced?: string[];
}

/**
 * Which pack rewards are live on which channel, from the assignments. Null
 * when no channel has a pack (the rotation never ran): in_rotation decides.
 */
export function liveFrom(packs: Pack[], assignments: Assignment[]): LiveFn | null {
  if (!assignments.some((a) => a.packId)) return null;
  const managed = new Set(packs.flatMap((p) => p.rewardIds));
  const byUser = new Map(assignments.map((a) => [a.userId, new Set(packs.find((p) => p.id === a.packId)?.rewardIds ?? [])]));
  return (rewardId, userId) => (managed.has(rewardId) ? (byUser.get(userId)?.has(rewardId) ?? false) : undefined);
}

/** liveFrom, read from the database: what rewards.ts asks before it pushes a reward. */
export async function loadLive(packs: Pick<PacksStore, "listPacks" | "assignments">, serverId: string): Promise<LiveFn | null> {
  const assignments = await packs.assignments(serverId);
  if (!assignments.some((a) => a.packId)) return null;
  return liveFrom(await packs.listPacks(serverId), assignments);
}

/**
 * Picks a pack for each streamer in `who`: one nobody else has right now and
 * not the one they had; if that can't be done for everyone, as few clashes as
 * possible (a repeat counts less than a pack two channels share).
 */
export function pickPacks(packs: Pack[], who: string[], current: Map<string, string | null>, random: () => number): Map<string, Pack> {
  let best: { picks: Map<string, Pack>; cost: number } | null = null;
  for (let attempt = 0; attempt < 40 && best?.cost !== 0; attempt++) {
    const order = [...who];
    for (let i = order.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      [order[i], order[j]] = [order[j]!, order[i]!];
    }
    const taken = new Map<string, number>();
    for (const [user, packId] of current) if (packId && !who.includes(user)) taken.set(packId, (taken.get(packId) ?? 0) + 1);
    const picks = new Map<string, Pack>();
    let cost = 0;
    for (const user of order) {
      const score = (p: Pack) => (taken.get(p.id) ?? 0) * 10 + (p.id === current.get(user) ? 1 : 0);
      const lowest = Math.min(...packs.map(score));
      const options = packs.filter((p) => score(p) === lowest);
      const pack = options[Math.floor(random() * options.length)]!;
      cost += lowest;
      picks.set(user, pack);
      taken.set(pack.id, (taken.get(pack.id) ?? 0) + 1);
    }
    if (!best || cost < best.cost) best = { picks, cost };
  }
  return best?.picks ?? new Map();
}

export function createRotationService(deps: {
  packs: PacksStore;
  rewards: RewardsService;
  rewardsStore: Pick<RewardsStore, "listRewards" | "links">;
  /** Announces a new pack in the streamers' chats; off without it. */
  announcer?: AnnouncerFactory;
  now: () => number;
  log: (message: string) => void;
  /** For tests; Math.random otherwise. */
  random?: () => number;
}) {
  const random = deps.random ?? Math.random;
  const listeners = new Set<(event: RotationEvent) => void>();
  // Everything for one server runs in order: a tick must not switch while a
  // console's start is still putting rewards on Twitch.
  const queues = new Map<string, Promise<unknown>>();

  function serial<T>(serverId: string, fn: () => Promise<T>): Promise<T> {
    const run = (queues.get(serverId) ?? Promise.resolve()).catch(() => {}).then(fn);
    queues.set(serverId, run);
    void run.finally(() => {
      if (queues.get(serverId) === run) queues.delete(serverId);
    }).catch(() => {});
    return run;
  }

  function emit(event: Omit<RotationEvent, "at">): void {
    const full = { ...event, at: new Date(deps.now()).toISOString() };
    deps.log(`[minecraft] rotation ${full.kind}${full.packName ? ` ${full.packName}` : ""} changed=${full.changed} server=${full.serverId}${full.errors.length ? ` errors=${full.errors.length}` : ""}`);
    for (const listener of listeners) {
      try {
        listener(full);
      } catch {
        // A listener is a dev console.
      }
    }
  }

  function endsAt(a: Assignment | undefined, packs: Pack[]): number | null {
    const pack = a && packs.find((p) => p.id === a.packId);
    return pack && a.startedAt ? Date.parse(a.startedAt) + pack.durationMinutes * 60_000 : null;
  }

  function view(state: RotationState | null, packs: Pack[], links: PlayerLink[], assignments: Assignment[]): RotationView {
    const running = state?.running ?? false;
    const channels = links.map((link): ChannelView => {
      const a = assignments.find((x) => x.userId === link.userId);
      const end = running ? endsAt(a, packs) : null;
      return { user_id: link.userId, twitch_login: link.twitchLogin, pack_id: a?.packId ?? null, started_at: a?.startedAt ?? null, ends_at: end === null ? null : new Date(end).toISOString() };
    });
    const ends = channels.map((c) => c.ends_at).filter((e): e is string => !!e).sort();
    return { running, channels, ends_at: ends[0] ?? null };
  }

  /**
   * Makes each channel show its pack's rewards and none of the other packs'.
   * `before` is what was live, to take old rewards out first and count the changes.
   */
  async function apply(serverId: string, before: LiveFn | null, beforePacks: Pack[], packs: Pack[], assignments: Assignment[]): Promise<{ changed: number; errors: string[] }> {
    const live = liveFrom(packs, assignments);
    const managed = new Set([...beforePacks, ...packs].flatMap((p) => p.rewardIds));
    const [rows, links] = await Promise.all([deps.rewardsStore.listRewards(serverId), deps.rewardsStore.links(serverId)]);
    const on = (fn: LiveFn | null, rewardId: string, userId: string, fallback: boolean) => fn?.(rewardId, userId) ?? fallback;
    let changed = 0;
    const errors: string[] = [];
    const work = rows
      .filter((r) => managed.has(r.id))
      .map((row) => {
        const flips = links.filter((l) => on(before, row.id, l.userId, row.in_rotation) !== on(live, row.id, l.userId, false));
        return { row, flips: flips.length, goesOff: flips.some((l) => !on(live, row.id, l.userId, false)) };
      });
    // Out first, then in: no channel shows two packs at once.
    work.sort((a, b) => Number(b.goesOff) - Number(a.goesOff));
    for (const { row, flips } of work) {
      const anywhere = links.some((l) => on(live, row.id, l.userId, false));
      // Pushed even when nothing flips: a newly linked channel gets its copy.
      try {
        const result = await deps.rewards.setRotation(serverId, row.id, anywhere, live);
        changed += flips;
        errors.push(...result.errors.map((e) => `${row.title} · ${e}`));
      } catch (err) {
        errors.push(`${row.title}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    return { changed, errors };
  }

  /** Announces on each switched channel that wants it, if its new pack has rewards. */
  async function announce(links: PlayerLink[], picks: Map<string, Pack>, errors: string[]): Promise<string[] | undefined> {
    if (!deps.announcer) return undefined;
    const announced: string[] = [];
    for (const link of links) {
      const pack = picks.get(link.userId);
      if (!pack || !pack.rewardIds.length || !link.announcePacks) continue;
      try {
        await deps.announcer(link.twitchUserId).sendAnnouncement(NEW_PACK_ANNOUNCEMENT);
        announced.push(link.twitchLogin);
      } catch (err) {
        errors.push(`${link.twitchLogin} · chat announcement: ${describeTwitchError(err).message}`);
      }
    }
    return announced;
  }

  /**
   * Gives each streamer in `startAt` a new random pack, live from that time,
   * and puts it on their channel. The others keep theirs. `current` is the
   * assignments as they were (read before a pack delete nulls them).
   */
  async function switchChannels(serverId: string, packs: Pack[], beforePacks: Pack[], current: Assignment[], startAt: Map<string, number>, kind: RotationEvent["kind"]) {
    const links = await deps.rewardsStore.links(serverId);
    const mine = current.filter((a) => links.some((l) => l.userId === a.userId));
    const who = links.map((l) => l.userId).filter((u) => startAt.has(u));
    const picks = pickPacks(packs, who, new Map(mine.map((a) => [a.userId, a.packId])), random);
    const changes: Assignment[] = who.map((userId) => ({ userId, packId: picks.get(userId)!.id, startedAt: new Date(startAt.get(userId)!).toISOString() }));
    await deps.packs.setRotation(serverId, { running: true, packId: null, startedAt: null });
    await deps.packs.setAssignments(serverId, changes);
    const next = [...mine.filter((a) => !startAt.has(a.userId)), ...changes];
    const result = await apply(serverId, liveFrom(beforePacks, mine), beforePacks, packs, next);
    const announced = await announce(links, picks, result.errors);
    const named = links.filter((l) => picks.has(l.userId)).map((l) => ({ login: l.twitchLogin, pack: picks.get(l.userId)!.name }));
    emit({ serverId, kind, packName: named.map((p) => `${p.login}="${p.pack}"`).join(" "), picks: named, ...result, ...(announced ? { announced } : {}) });
    return result;
  }

  function parsePack(input: { name: unknown; duration_minutes: unknown; reward_ids: unknown }, ownRewardIds: Set<string>) {
    const name = typeof input.name === "string" ? input.name.trim() : "";
    if (!name || name.length > PACK_LIMITS.name) throw new RewardError(`A pack needs a name of 1 to ${PACK_LIMITS.name} characters.`);
    const minutes = input.duration_minutes;
    if (typeof minutes !== "number" || !Number.isInteger(minutes) || minutes < PACK_LIMITS.minMinutes || minutes > PACK_LIMITS.maxMinutes) {
      throw new RewardError(`A pack runs ${PACK_LIMITS.minMinutes} to ${PACK_LIMITS.maxMinutes} minutes.`);
    }
    const rewardIds = Array.isArray(input.reward_ids) ? [...new Set(input.reward_ids.filter((id): id is string => typeof id === "string" && ownRewardIds.has(id)))] : [];
    return { name, durationMinutes: minutes, rewardIds };
  }

  async function listView(serverId: string) {
    const [packs, state, links, assignments] = await Promise.all([
      deps.packs.listPacks(serverId),
      deps.packs.rotation(serverId),
      deps.rewardsStore.links(serverId),
      deps.packs.assignments(serverId),
    ]);
    return { packs, rotation: view(state, packs, links, assignments) };
  }

  /** Every streamer gets a new pack now. */
  async function reshuffle(serverId: string, kind: RotationEvent["kind"]) {
    const packs = await deps.packs.listPacks(serverId);
    if (!packs.length) throw new RewardError("Make a pack first.");
    const now = deps.now();
    const everyone = new Map((await deps.rewardsStore.links(serverId)).map((l) => [l.userId, now]));
    await switchChannels(serverId, packs, packs, await deps.packs.assignments(serverId), everyone, kind);
  }

  return {
    listen(listener: (event: RotationEvent) => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    list: listView,

    savePack(serverId: string, id: string | null, input: { name: unknown; duration_minutes: unknown; reward_ids: unknown }) {
      return serial(serverId, async () => {
        const own = new Set((await deps.rewardsStore.listRewards(serverId)).map((r) => r.id));
        const pack = parsePack(input, own);
        const before = await deps.packs.listPacks(serverId);
        let packId: string;
        try {
          packId = await deps.packs.savePack(serverId, id, pack);
        } catch (err) {
          if (String(err).includes("minecraft_reward_packs_server_name_key")) throw new RewardError("Another pack already has this name.");
          throw err;
        }
        // A live pack changed: show its new rewards now, on the channels that have it.
        const assignments = await deps.packs.assignments(serverId);
        if (assignments.some((a) => a.packId === packId)) {
          const packs = await deps.packs.listPacks(serverId);
          const result = await apply(serverId, liveFrom(before, assignments), before, packs, assignments);
          emit({ serverId, kind: "updated", packName: `"${pack.name}"`, ...result });
        }
        return listView(serverId);
      });
    },

    deletePack(serverId: string, id: string) {
      return serial(serverId, async () => {
        const before = await deps.packs.listPacks(serverId);
        const state = await deps.packs.rotation(serverId);
        // Read before the delete: the database nulls the holders' pack.
        const current = await deps.packs.assignments(serverId);
        const holders = current.filter((a) => a.packId === id);
        await deps.packs.deletePack(serverId, id);
        const packs = before.filter((p) => p.id !== id);
        if (!holders.length) return listView(serverId);
        if (state?.running && packs.length) {
          const now = deps.now();
          await switchChannels(serverId, packs, before, current, new Map(holders.map((a) => [a.userId, now])), "switched");
        } else {
          // No new pack for them: the gone pack's rewards just come out.
          const cleared = holders.map((a) => ({ ...a, packId: null, startedAt: null }));
          await deps.packs.setAssignments(serverId, cleared);
          const after = current.map((a) => (a.packId === id ? { ...a, packId: null, startedAt: null } : a));
          const result = await apply(serverId, liveFrom(before, current), before, packs, after);
          emit({ serverId, kind: "updated", ...result });
        }
        return listView(serverId);
      });
    },

    reorder(serverId: string, ids: string[]) {
      return serial(serverId, async () => {
        const packs = await deps.packs.listPacks(serverId);
        const known = new Set(packs.map((p) => p.id));
        if (ids.length !== packs.length || !ids.every((id) => known.has(id))) throw new RewardError("The pack list changed; reload and try again.");
        await deps.packs.setPositions(serverId, ids);
        return listView(serverId);
      });
    },

    /** Starts (or restarts) the rotation: every streamer gets a new random pack now. */
    start(serverId: string) {
      return serial(serverId, async () => {
        await reshuffle(serverId, "started");
        return listView(serverId);
      });
    },

    /** Every streamer gets a new random pack now. Starts the rotation if it wasn't running. */
    next(serverId: string) {
      return serial(serverId, async () => {
        const state = await deps.packs.rotation(serverId);
        await reshuffle(serverId, state?.running ? "switched" : "started");
        return listView(serverId);
      });
    },

    /** Stops switching. Whatever is live stays live. */
    stop(serverId: string) {
      return serial(serverId, async () => {
        await deps.packs.setRotation(serverId, { running: false, packId: null, startedAt: null });
        emit({ serverId, kind: "stopped", changed: 0, errors: [] });
        return listView(serverId);
      });
    },

    /** Gives a new pack to every channel of a running rotation whose pack is over (or that has none yet). Called by a timer. */
    async tick(): Promise<void> {
      const running = await deps.packs.runningRotations();
      for (const state of running) {
        await serial(state.serverId, async () => {
          // Re-read inside the queue: a console may have changed it meanwhile.
          const current = await deps.packs.rotation(state.serverId);
          if (!current?.running) return;
          const packs = await deps.packs.listPacks(state.serverId);
          if (!packs.length) return;
          const now = deps.now();
          const [links, assignments] = await Promise.all([deps.rewardsStore.links(state.serverId), deps.packs.assignments(state.serverId)]);
          const shortest = Math.min(...packs.map((p) => p.durationMinutes)) * 60_000;
          const due = new Map<string, number>();
          for (const link of links) {
            const end = endsAt(assignments.find((a) => a.userId === link.userId), packs);
            if (end === null) due.set(link.userId, now);
            // Keep the cadence (the next pack starts when this one ended), unless
            // we're so late that a pack would already be over.
            else if (now >= end) due.set(link.userId, now - end < shortest ? end : now);
          }
          if (due.size) await switchChannels(state.serverId, packs, packs, assignments, due, "switched");
        }).catch((err) => deps.log(`[minecraft] rotation tick failed server=${state.serverId}: ${err instanceof Error ? err.message : String(err)}`));
      }
    },
  };
}

export type RotationService = ReturnType<typeof createRotationService>;
