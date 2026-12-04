import { villagePresenceSchema, villagerDoneSchema } from "@repo/schemas/minecraft/bridge";
import { villagerStreamId } from "@repo/schemas/minecraft/villager";
import type { MinecraftBridge } from "../bridge";
import type { PlayerLink } from "../rewards-store";
import { pcmBase64, type WizardTts } from "../wizard/tts";
import { chatLine, chatRemoval, type ChatLine, type ChatRemoval } from "./filter";

// Villager chat: vanilla villagers say lines from the Twitch chat of the streamers standing in their village. The mod
// says who is in which village (village.presence); each streamer's chat fills a short queue of fresh lines; every
// village takes a line in turn from the streamers in it (round-robin, newest line first), voices it with the chatter's
// own voice from a small pool, and sends villager.say plus the audio. The village waits for villager.done (or a
// timeout) and a gap before its next line. A per-server hourly character budget caps what ElevenLabs costs.

/** Lines kept per streamer; older ones fall out. */
const QUEUE_SIZE = 5;
/** A line older than this is stale: nobody remembers what it answered. */
const LINE_TTL_MS = 20_000;
/** A village whose villager.done never came is free again after this. */
const BUSY_TIMEOUT_MS = 35_000;
/** Quiet after a line ends, before the next one. */
const AFTER_LINE_MS = 1_500;
/** How long a player's link (or that it has none) is believed. */
const LINK_TTL_MS = 60_000;
const HOUR_MS = 3_600_000;

export type VillagerEvent =
  | { stage: "queued"; serverId: string; streamer: string; chatter: string; text: string }
  | { stage: "spoken"; serverId: string; village: string; streamer: string; chatter: string; text: string; voice: string | null }
  | { stage: "done"; serverId: string; village: string; spoken: boolean }
  | { stage: "skipped"; serverId: string; village?: string; detail: string }
  | { stage: "presence"; serverId: string; villages: { village: string; players: string[] }[] };

export interface VillagerChatDeps {
  bridge: Pick<MinecraftBridge, "send" | "tap">;
  links: { linkByPlayer(serverId: string, playerUuid: string): Promise<PlayerLink | null> };
  /** A voice by ElevenLabs voice id; null: no voice (the line is only shown). */
  tts: ((voiceId: string) => WizardTts) | null;
  voices: string[];
  enabled: boolean;
  /** Least time between the starts of two lines in one village. */
  gapMs: number;
  /** Characters voiced per server per hour. */
  hourlyChars: number;
  now(): number;
  log(message: string): void;
}

interface Queued extends ChatLine {
  at: number;
}

interface Village {
  players: string[];
  /** The line being said, until villager.done. */
  busy: { streamId: string; until: number; controller: AbortController } | null;
  /** When the last line started and ended. */
  startedAt: number;
  endedAt: number;
  /** The streamer (user id) whose line came last, for round-robin. */
  lastStreamer: string | null;
}

interface Server {
  villages: Map<string, Village>;
  /** Characters voiced, with when. */
  spent: { at: number; chars: number }[];
  n: number;
  overBudgetLogged: number;
  lastPresence?: string;
}

/** Stable small hash, so a chatter keeps their voice across restarts. */
export function voiceFor(chatterId: string, voices: string[]): string | null {
  if (!voices.length) return null;
  let h = 2166136261;
  for (let i = 0; i < chatterId.length; i++) h = Math.imul(h ^ chatterId.charCodeAt(i), 16777619);
  return voices[(h >>> 0) % voices.length]!;
}

export function createVillagerChatDirector(deps: VillagerChatDeps) {
  const servers = new Map<string, Server>();
  /** `${serverId}|${uuid}` → the player's link (null: not a streamer), with when it was read. */
  const linkCache = new Map<string, { link: PlayerLink | null; at: number }>();
  /** Streamer user id → their fresh chat lines, oldest first. */
  const queues = new Map<string, Queued[]>();
  const listeners = new Set<(event: VillagerEvent) => void>();
  const notPresentLogged = new Map<string, number>();

  function emit(event: VillagerEvent): void {
    for (const listener of listeners) {
      try {
        listener(event);
      } catch {
        // a console that went away
      }
    }
  }

  function serverOf(serverId: string): Server {
    let server = servers.get(serverId);
    if (!server) {
      server = { villages: new Map(), spent: [], n: 0, overBudgetLogged: 0 };
      servers.set(serverId, server);
    }
    return server;
  }

  /** The link of a player if it is known now; reads it in the background when it isn't (or is old). */
  function linkOf(serverId: string, uuid: string): PlayerLink | null {
    const key = `${serverId}|${uuid}`;
    const cached = linkCache.get(key);
    if (!cached || deps.now() - cached.at > LINK_TTL_MS) {
      // Keep the old answer meanwhile; mark it read now so one lookup runs at a time
      linkCache.set(key, { link: cached?.link ?? null, at: deps.now() });
      void deps.links
        .linkByPlayer(serverId, uuid)
        .then((link) => linkCache.set(key, { link, at: deps.now() }))
        .catch((err) => deps.log(`[villagers] link of ${uuid} not read: ${err instanceof Error ? err.message : String(err)}`));
    }
    return cached?.link ?? null;
  }

  /** The streamers standing in a village, in a stable order. */
  function streamersIn(serverId: string, village: Village): PlayerLink[] {
    const seen = new Map<string, PlayerLink>();
    for (const uuid of village.players) {
      const link = linkOf(serverId, uuid);
      if (link && !seen.has(link.userId)) seen.set(link.userId, link);
    }
    return [...seen.values()].sort((a, b) => a.userId.localeCompare(b.userId));
  }

  /** Where a streamer stands in a village (any server), if they do: only their chat is kept. */
  function present(userId: string): { serverId: string; link: PlayerLink } | null {
    for (const [serverId, server] of servers) {
      for (const village of server.villages.values()) {
        for (const uuid of village.players) {
          const link = linkCache.get(`${serverId}|${uuid}`)?.link;
          if (link?.userId === userId) return { serverId, link };
        }
      }
    }
    return null;
  }

  function fresh(userId: string): Queued[] {
    const now = deps.now();
    const queue = (queues.get(userId) ?? []).filter((line) => now - line.at < LINE_TTL_MS);
    if (queue.length) queues.set(userId, queue);
    else queues.delete(userId);
    return queue;
  }

  function charsSpent(server: Server): number {
    const now = deps.now();
    server.spent = server.spent.filter((s) => now - s.at < HOUR_MS);
    return server.spent.reduce((sum, s) => sum + s.chars, 0);
  }

  async function speak(serverId: string, streamId: string, frames: AsyncIterable<Int16Array>, controller: AbortController): Promise<void> {
    let seq = 0;
    let samples = 0;
    try {
      for await (const piece of frames) {
        if (controller.signal.aborted) break;
        if (!deps.bridge.send(serverId, { type: "audio.chunk", stream_id: streamId, seq, pcm: pcmBase64(piece) })) {
          controller.abort();
          break;
        }
        seq++;
        samples += piece.length;
      }
    } catch (err) {
      if (!controller.signal.aborted) deps.log(`[villagers] voice failed: ${err instanceof Error ? err.message : String(err)}`);
      deps.bridge.send(serverId, { type: "audio.end", stream_id: streamId, samples, aborted: true });
      return;
    }
    deps.bridge.send(serverId, { type: "audio.end", stream_id: streamId, samples, ...(controller.signal.aborted ? { aborted: true } : {}) });
  }

  /** The next line for a village: the next streamer in turn who has one, their newest line. */
  function pick(serverId: string, village: Village): { link: PlayerLink; line: Queued } | null {
    const streamers = streamersIn(serverId, village);
    if (!streamers.length) return null;
    const after = village.lastStreamer ? streamers.findIndex((s) => s.userId === village.lastStreamer) : -1;
    for (let i = 1; i <= streamers.length; i++) {
      const link = streamers[(after + i) % streamers.length]!;
      const queue = fresh(link.userId);
      const line = queue.pop();
      if (!line) continue;
      if (queue.length) queues.set(link.userId, queue);
      else queues.delete(link.userId);
      return { link, line };
    }
    return null;
  }

  function sayIn(serverId: string, server: Server, villageId: string, village: Village): void {
    const now = deps.now();
    if (village.busy) {
      if (now < village.busy.until) return;
      village.busy.controller.abort();
      village.busy = null;
      village.endedAt = now;
    }
    if (now - village.startedAt < deps.gapMs || now - village.endedAt < AFTER_LINE_MS) return;
    const picked = pick(serverId, village);
    if (!picked) return;
    const { link, line } = picked;
    if (charsSpent(server) + line.text.length > deps.hourlyChars) {
      if (now - server.overBudgetLogged > 60_000) {
        server.overBudgetLogged = now;
        deps.log(`[villagers] hourly budget used up server=${serverId} (${deps.hourlyChars} chars)`);
        emit({ stage: "skipped", serverId, village: villageId, detail: "hourly budget used up" });
      }
      return;
    }
    const voice = deps.tts ? voiceFor(line.chatterId, deps.voices) : null;
    const streamId = villagerStreamId(villageId, server.n++);
    const audio = Boolean(deps.tts && voice);
    if (!deps.bridge.send(serverId, { type: "villager.say", village: villageId, stream_id: streamId, chatter: line.chatter.slice(0, 64), text: line.text, audio })) {
      emit({ stage: "skipped", serverId, village: villageId, detail: "villager.say not sent" });
      return;
    }
    const controller = new AbortController();
    village.busy = { streamId, until: now + BUSY_TIMEOUT_MS, controller };
    village.startedAt = now;
    village.lastStreamer = link.userId;
    if (audio) server.spent.push({ at: now, chars: line.text.length });
    deps.log(`[villagers] ${villageId} says (${link.twitchLogin}) ${line.chatter}: "${line.text}" server=${serverId}`);
    emit({ stage: "spoken", serverId, village: villageId, streamer: link.twitchLogin, chatter: line.chatter, text: line.text, voice });
    if (audio && deps.tts && voice) void speak(serverId, streamId, deps.tts(voice)(line.text, controller.signal), controller);
  }

  function onPresence(serverId: string, villages: { village: string; players: string[] }[]): void {
    const server = serverOf(serverId);
    const next = new Map<string, Village>();
    for (const { village: id, players } of villages) {
      const old = server.villages.get(id);
      const lower = players.map((p) => p.toLowerCase());
      for (const uuid of lower) linkOf(serverId, uuid);
      next.set(id, old ? { ...old, players: lower } : { players: lower, busy: null, startedAt: 0, endedAt: 0, lastStreamer: null });
    }
    // A village nobody stands in any more: its line may finish (the mod answers villager.done), but nothing new starts
    server.villages = next;
    const summary = villages.map((v) => `${v.village}:${v.players.length}`).join(" ") || "nobody";
    if (summary !== server.lastPresence) {
      server.lastPresence = summary;
      deps.log(`[villagers] presence server=${serverId}: ${summary}`);
    }
    emit({ stage: "presence", serverId, villages });
  }

  function onDone(serverId: string, villageId: string, streamId: string, spoken: boolean): void {
    const village = servers.get(serverId)?.villages.get(villageId);
    if (village?.busy?.streamId === streamId) {
      // Stop streaming a line the mod dropped (no villager could say it)
      if (!spoken) village.busy.controller.abort();
      village.busy = null;
      village.endedAt = deps.now();
    }
    emit({ stage: "done", serverId, village: villageId, spoken });
  }

  function remove(userId: string, removal: ChatRemoval): void {
    const queue = queues.get(userId);
    if (!queue) return;
    const kept =
      removal.kind === "all" ? []
      : removal.kind === "message" ? queue.filter((line) => line.id !== removal.id)
      : queue.filter((line) => line.chatterId !== removal.userId && line.chatterLogin !== removal.login);
    if (kept.length) queues.set(userId, kept);
    else queues.delete(userId);
  }

  deps.bridge.tap((event) => {
    if (event.kind === "disconnect") {
      const server = servers.get(event.serverId);
      for (const village of server?.villages.values() ?? []) village.busy?.controller.abort();
      servers.delete(event.serverId);
      return;
    }
    if (event.kind !== "in" || !event.raw.includes('"village')) return;
    let raw: unknown;
    try {
      raw = JSON.parse(event.raw);
    } catch {
      return;
    }
    const type = (raw as { type?: unknown })?.type;
    if (type === "village.presence") {
      const msg = villagePresenceSchema.safeParse(raw);
      if (!msg.success) return deps.log(`[villagers] bad village.presence: ${msg.error.issues[0]?.message ?? "?"}`);
      onPresence(event.serverId, msg.data.villages);
    } else if (type === "villager.done") {
      const msg = villagerDoneSchema.safeParse(raw);
      if (!msg.success) return deps.log(`[villagers] bad villager.done: ${msg.error.issues[0]?.message ?? "?"}`);
      onDone(event.serverId, msg.data.village, msg.data.stream_id, msg.data.spoken);
    }
  });

  return {
    /** A Twitch chat event of streamer `userId` (channel.chat.message, or a moderation event that removes lines). */
    chat(userId: string, type: string, payload: unknown): void {
      if (!deps.enabled) return;
      const removal = chatRemoval(type, payload);
      if (removal) return remove(userId, removal);
      const line = chatLine(payload);
      if (!line) {
        const last = notPresentLogged.get(`skip|${userId}`) ?? 0;
        if (deps.now() - last > 60_000) {
          notPresentLogged.set(`skip|${userId}`, deps.now());
          const text = (payload as { message?: { text?: unknown } } | null)?.message?.text;
          deps.log(`[villagers] chat of user=${userId} skipped (filtered or unreadable): ${typeof text === "string" ? JSON.stringify(text.slice(0, 60)) : `keys=${Object.keys((payload as object) ?? {}).slice(0, 12).join(",")}`}`);
        }
        return;
      }
      const where = present(userId);
      if (!where) {
        // Once a minute per streamer: why their chat isn't said
        const last = notPresentLogged.get(userId) ?? 0;
        if (deps.now() - last > 60_000) {
          notPresentLogged.set(userId, deps.now());
          deps.log(`[villagers] chat of user=${userId} not said: they stand in no village (or aren't linked)`);
        }
        return;
      }
      deps.log(`[villagers] queued (${where.link.twitchLogin}) ${line.chatter}: "${line.text}"`);
      const queue = fresh(userId);
      queue.push({ ...line, at: deps.now() });
      queues.set(userId, queue.slice(-QUEUE_SIZE));
      emit({ stage: "queued", serverId: where.serverId, streamer: where.link.twitchLogin, chatter: line.chatter, text: line.text });
    },

    /** One step: every free village whose gap is over says its next line. Run about once a second. */
    tick(): void {
      if (!deps.enabled) return;
      for (const [serverId, server] of servers) {
        for (const [villageId, village] of server.villages) sayIn(serverId, server, villageId, village);
      }
    },

    /** The streamers standing in some village of a server right now (for the dev console's fake chat). */
    presentStreamers(serverId: string): PlayerLink[] {
      const server = servers.get(serverId);
      if (!server) return [];
      const all = new Map<string, PlayerLink>();
      for (const village of server.villages.values()) for (const link of streamersIn(serverId, village)) all.set(link.userId, link);
      return [...all.values()];
    },

    status(serverId: string) {
      const server = servers.get(serverId);
      return {
        enabled: deps.enabled,
        voice: Boolean(deps.tts && deps.voices.length),
        voices: deps.voices.length,
        chars_this_hour: server ? charsSpent(server) : 0,
        hourly_chars: deps.hourlyChars,
        villages: server ? [...server.villages].map(([village, v]) => ({ village, players: v.players.length, busy: Boolean(v.busy) })) : [],
      };
    },

    listen(listener: (event: VillagerEvent) => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export type VillagerChatDirector = ReturnType<typeof createVillagerChatDirector>;
