import { COEN_GESTURES, COEN_MAX_LINES, coenStreamId, type CoenGesture } from "@repo/schemas/minecraft/coen";
import { coenChatSchema, coenDoneSchema, coenKilledSchema, coenMeetSchema } from "@repo/schemas/minecraft/events";
import type { MinecraftBridge } from "../bridge";
import { pcmBase64, type WizardTts } from "../wizard/tts";
import type { LiveTts } from "../wizard/tts-ws";
import type { CoenBrain, CoenExchange, CoenSaid, CoenTalk } from "./brain";
import { gossipText, MAX_GOSSIP_ENTRIES, MAX_NOTED_PLAYERS, memoryText, type CoenMemoryStore } from "./memory";
import { COEN_MAX_SPEECH } from "./persona";

// AI Coen's talks. The mod starts one when players walk up to a Coen (coen.meet), sends what they say (coen.chat) and
// ends it (coen.done). For every turn the brain writes his line, which goes back as coen.perform with his voice as
// audio.chunk frames; with the live voice his line starts (coen.speak) while it is still being written. After a talk
// he makes a note on each player. One memory for every Coen of a server (memory.ts).

interface Player {
  name: string;
  uuid: string;
}

interface Session {
  serverId: string;
  id: string;
  village?: string;
  time?: string;
  weather?: string;
  asked?: boolean;
  /** Everyone who was ever in this talk, by lowercase name. */
  players: Map<string, Player>;
  /** The players he greeted, with what he remembered of them then. */
  greeted: { name: string; memory: string }[];
  /** Players whose memory already went into the talk (uuid). */
  recalled: Set<string>;
  gossip: string;
  greeting: CoenSaid | null;
  exchanges: CoenExchange[];
  /** Lowercase names of players who claimed to be Coen. */
  claims: Set<string>;
  controller: AbortController | null;
  at: number;
}

export interface CoenDirectorDeps {
  bridge: Pick<MinecraftBridge, "send" | "tap">;
  /** Null: no key, he can't talk. */
  brain: CoenBrain | null;
  /** His voice as the line is written; null: off. */
  liveTts: LiveTts | null;
  /** His voice for a finished line (when the live one is off); null: no voice. */
  tts: WizardTts | null;
  memory: CoenMemoryStore;
  enabled: boolean;
  /** Brain calls per server per hour. */
  hourlyLimit: number;
  now(): number;
  log(message: string): void;
}

const HOUR_MS = 3_600_000;
/** A talk the mod never ended is dropped after this long without a word. */
const SESSION_TTL_MS = 20 * 60_000;

/** Speech for the voice, capped at `room` characters: cut at a word boundary. */
function fit(text: string, room: number): string {
  if (text.length <= room) return text;
  const cut = text.slice(0, Math.max(0, room));
  const space = cut.lastIndexOf(" ");
  return space > 0 ? cut.slice(0, space) : cut;
}

export function createCoenDirector(deps: CoenDirectorDeps) {
  const sessions = new Map<string, Session>();
  const spent = new Map<string, number[]>();
  const key = (serverId: string, session: string) => `${serverId}|${session}`;

  /** Takes one brain call from the server's hourly budget; false when it is used up. */
  function spend(serverId: string): boolean {
    const now = deps.now();
    const times = (spent.get(serverId) ?? []).filter((t) => now - t < HOUR_MS);
    if (times.length >= deps.hourlyLimit) {
      spent.set(serverId, times);
      return false;
    }
    times.push(now);
    spent.set(serverId, times);
    return true;
  }

  async function recall(session: Session, player: Player): Promise<string> {
    session.recalled.add(player.uuid);
    try {
      return memoryText(await deps.memory.read(session.serverId, player.uuid), deps.now());
    } catch (err) {
      deps.log(`[coen] memory of ${player.name} not read: ${err instanceof Error ? err.message : String(err)}`);
      return "";
    }
  }

  function talkOf(session: Session): CoenTalk {
    return {
      ...(session.village ? { village: session.village } : {}),
      ...(session.time ? { time: session.time } : {}),
      ...(session.weather ? { weather: session.weather } : {}),
      ...(session.asked ? { asked: true } : {}),
      players: session.greeted,
      gossip: session.gossip,
      greeting: session.greeting,
      exchanges: session.exchanges,
    };
  }

  function giveUp(session: Session, turn: number, why: string): void {
    deps.log(`[coen] gives up server=${session.serverId} session=${session.id} turn=${turn}: ${why}`);
    deps.bridge.send(session.serverId, { type: "coen.perform", session: session.id, turn, text: "", action: "none", audio: false, give_up: true });
  }

  /** Streams his voice; an aborted or failed stream ends with aborted=true so the mod mimes the rest. */
  async function speak(session: Session, streamId: string, frames: AsyncIterable<Int16Array>, controller: AbortController): Promise<void> {
    let seq = 0;
    let samples = 0;
    try {
      for await (const piece of frames) {
        if (controller.signal.aborted) break;
        if (!deps.bridge.send(session.serverId, { type: "audio.chunk", stream_id: streamId, seq, pcm: pcmBase64(piece) })) {
          controller.abort();
          break;
        }
        seq++;
        samples += piece.length;
      }
    } catch (err) {
      if (!controller.signal.aborted) {
        deps.log(`[coen] voice failed: ${err instanceof Error ? err.message : String(err)}`);
        deps.bridge.send(session.serverId, { type: "audio.end", stream_id: streamId, samples, aborted: true });
        return;
      }
    }
    deps.bridge.send(session.serverId, { type: "audio.end", stream_id: streamId, samples, ...(controller.signal.aborted ? { aborted: true } : {}) });
  }

  async function answer(session: Session, turn: number): Promise<void> {
    if (!deps.enabled || !deps.brain) return giveUp(session, turn, deps.enabled ? "no brain" : "disabled");
    if (!spend(session.serverId)) return giveUp(session, turn, "hourly limit reached");
    session.controller?.abort();
    const controller = new AbortController();
    session.controller = controller;
    const started = deps.now();
    const exchange = turn === 0 ? null : (session.exchanges.at(-1) ?? null);

    // What he remembers of players who are new to the talk goes in with the lines he answers
    if (exchange) {
      for (const name of exchange.present) {
        const player = session.players.get(name.toLowerCase());
        if (player && !session.recalled.has(player.uuid)) exchange.memories.push({ name: player.name, text: await recall(session, player) });
      }
      if (controller.signal.aborted) return;
    }

    // His voice can start before the line is complete: the socket opens now, alongside the brain call
    const live = deps.liveTts ? deps.liveTts.open() : null;
    const early: { to?: string; gesture?: CoenGesture } = {};
    const streamId = coenStreamId(session.id, turn);
    let spoken = "";
    let voice: Promise<void> | null = null;
    const present = (name: string | undefined) => (name ? session.players.get(name.toLowerCase())?.name : undefined);
    const onSpeech = (text: string) => {
      if (!live || controller.signal.aborted) return;
      let piece = voice ? text : text.trimStart();
      if (!piece) return;
      piece = fit(piece, COEN_MAX_SPEECH - spoken.length);
      if (!piece) return;
      if (!voice) {
        const to = present(early.to);
        if (!deps.bridge.send(session.serverId, { type: "coen.speak", session: session.id, turn, ...(to ? { to } : {}), ...(early.gesture ? { gesture: early.gesture } : {}) })) {
          controller.abort();
          return;
        }
        voice = speak(session, streamId, live.frames, controller);
      }
      spoken += piece;
      live.push(piece);
    };
    const onField = (field: "to" | "gesture", value: string | null) => {
      if (field === "to" && value) early.to = value;
      if (field === "gesture" && value && (COEN_GESTURES as readonly string[]).includes(value)) early.gesture = value as CoenGesture;
    };

    let said: CoenSaid;
    try {
      said = await deps.brain.answer(talkOf(session), live ? { speech: onSpeech, field: onField, signal: controller.signal } : { speech: () => {}, signal: controller.signal });
    } catch (err) {
      live?.abort();
      // A newer turn took over, or the talk ended: nothing to say for this one
      if (controller.signal.aborted) return;
      return giveUp(session, turn, `brain failed: ${err instanceof Error ? err.message : String(err)}`);
    }
    if (controller.signal.aborted) {
      live?.abort();
      return;
    }
    if (voice) {
      // What he actually said is what went to the voice
      live!.end();
      said = { ...said, speech: spoken.trim() };
    } else {
      live?.abort();
    }

    // He answers someone who is there; he only snaps at someone who just spoke to him
    const to = present(said.to);
    const spoke = exchange?.heard.some((line) => line.speaker.toLowerCase() === to?.toLowerCase()) ?? false;
    const action = said.action === "rage" && !(to && spoke) ? "none" : said.action;
    const claims = said.claimsCoen.map(present).filter((n): n is string => Boolean(n));
    for (const name of claims) session.claims.add(name.toLowerCase());
    said = { ...(to ? { to } : {}), ...(said.gesture ? { gesture: said.gesture } : {}), speech: said.speech, action, claimsCoen: claims };
    if (exchange) exchange.said = said;
    else session.greeting = said;
    session.at = deps.now();

    const later = !voice && said.speech && deps.tts ? deps.tts : null;
    const sent = deps.bridge.send(session.serverId, {
      type: "coen.perform",
      session: session.id,
      turn,
      text: said.speech,
      ...(to ? { to } : {}),
      ...(said.gesture ? { gesture: said.gesture } : {}),
      action,
      audio: Boolean(voice) || Boolean(later),
      ...(voice ? { streamed: true } : {}),
    });
    deps.log(
      `[coen] server=${session.serverId} session=${session.id} turn=${turn} ${deps.now() - started} ms${exchange ? ` heard: ${JSON.stringify(exchange.heard.map((l) => `${l.speaker}: ${l.text}`))}` : " greeting"} said: ${JSON.stringify(said.speech)}${to ? ` to=${to}` : ""}${said.gesture ? ` gesture=${said.gesture}` : ""} action=${action}${claims.length ? ` claims_coen=${claims.join(",")}` : ""}`,
    );
    if (!sent) return;
    if (later) await speak(session, streamId, later(said.speech, controller.signal), controller);
    else if (voice) await voice;
  }

  function run(session: Session, turn: number): void {
    void answer(session, turn).catch((err) => deps.log(`[coen] turn failed server=${session.serverId} session=${session.id}: ${err instanceof Error ? err.message : String(err)}`));
  }

  /** After a talk: one more meeting for everyone he talked with, and his note on each. */
  async function takeNotes(session: Session): Promise<void> {
    const spokeTo = new Set<string>();
    for (const p of session.greeted) spokeTo.add(p.name.toLowerCase());
    for (const exchange of session.exchanges) for (const line of exchange.heard) spokeTo.add(line.speaker.toLowerCase());
    const players = [...spokeTo].map((n) => session.players.get(n)).filter((p): p is Player => Boolean(p)).slice(0, MAX_NOTED_PLAYERS);
    if (!players.length) return;
    const talked = session.exchanges.some((e) => e.said !== null);
    let entries: { name: string; entry: string }[] = [];
    if (talked && deps.brain && deps.enabled && spend(session.serverId)) {
      try {
        const journals = await Promise.all(players.map(async (p) => ({ name: p.name, journal: memoryText(await deps.memory.read(session.serverId, p.uuid).catch(() => null), deps.now()) })));
        entries = await deps.brain.remember(talkOf(session), journals);
      } catch (err) {
        deps.log(`[coen] notes failed session=${session.id}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    for (const player of players) {
      const entry = entries.find((e) => e.name.toLowerCase() === player.name.toLowerCase())?.entry ?? "";
      try {
        await deps.memory.write(session.serverId, player, { entry, village: session.village ?? null, claimsCoen: session.claims.has(player.name.toLowerCase()), seenAt: deps.now() });
        if (entry) deps.log(`[coen] noted on ${player.name}: ${entry}`);
      } catch (err) {
        deps.log(`[coen] note on ${player.name} not saved: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }

  function end(session: Session, notes: boolean): void {
    sessions.delete(key(session.serverId, session.id));
    session.controller?.abort();
    if (notes) void takeNotes(session).catch((err) => deps.log(`[coen] notes failed: ${err instanceof Error ? err.message : String(err)}`));
  }

  function join(session: Session, players: Player[]): void {
    for (const p of players) session.players.set(p.name.toLowerCase(), { name: p.name, uuid: p.uuid.toLowerCase() });
  }

  function fresh(serverId: string, id: string): Session {
    const now = deps.now();
    for (const old of [...sessions.values()]) if (now - old.at > SESSION_TTL_MS) end(old, false);
    const session: Session = { serverId, id, players: new Map(), greeted: [], recalled: new Set(), gossip: "", greeting: null, exchanges: [], claims: new Set(), controller: null, at: now };
    sessions.set(key(serverId, id), session);
    return session;
  }

  async function meet(serverId: string, data: { session: string; village?: string; players: Player[]; time?: string; weather?: string; asked?: boolean }): Promise<void> {
    const old = sessions.get(key(serverId, data.session));
    if (old) end(old, false);
    const session = fresh(serverId, data.session);
    session.village = data.village;
    session.time = data.time;
    session.weather = data.weather;
    session.asked = data.asked;
    join(session, data.players);
    const players = [...session.players.values()];
    session.greeted = await Promise.all(players.map(async (p) => ({ name: p.name, memory: await recall(session, p) })));
    try {
      session.gossip = gossipText(await deps.memory.gossip(serverId, players.map((p) => p.uuid), MAX_GOSSIP_ENTRIES), deps.now());
    } catch (err) {
      deps.log(`[coen] gossip not read: ${err instanceof Error ? err.message : String(err)}`);
    }
    // Ended meanwhile (they walked on)
    if (sessions.get(key(serverId, data.session)) !== session) return;
    run(session, 0);
  }

  deps.bridge.tap((event) => {
    if (event.kind === "disconnect") {
      for (const session of [...sessions.values()]) if (session.serverId === event.serverId) end(session, false);
      return;
    }
    if (event.kind !== "in" || !event.raw.includes('"coen.')) return;
    let raw: unknown;
    try {
      raw = JSON.parse(event.raw);
    } catch {
      return;
    }
    const type = (raw as { type?: unknown })?.type;
    if (type === "coen.meet") {
      const msg = coenMeetSchema.safeParse(raw);
      if (!msg.success) return deps.log(`[coen] bad coen.meet: ${msg.error.issues[0]?.message ?? "?"}`);
      void meet(event.serverId, msg.data.data).catch((err) => deps.log(`[coen] meet failed: ${err instanceof Error ? err.message : String(err)}`));
    } else if (type === "coen.chat") {
      const msg = coenChatSchema.safeParse(raw);
      if (!msg.success) return deps.log(`[coen] bad coen.chat: ${msg.error.issues[0]?.message ?? "?"}`);
      const data = msg.data.data;
      // A talk we don't know (ws-server restarted meanwhile): pick it up without a greeting
      const session = sessions.get(key(event.serverId, data.session)) ?? fresh(event.serverId, data.session);
      join(session, data.players);
      join(session, data.lines);
      const heard = data.lines.map((line) => ({ speaker: line.name, text: line.message, ...(line.voice ? { aloud: true } : {}) }));
      const present = data.players.map((p) => p.name);
      const last = session.exchanges.at(-1);
      if (last && last.said === null) {
        // He had not answered yet: this is said on top of it
        last.heard = [...last.heard, ...heard].slice(-COEN_MAX_LINES);
        last.present = present;
      } else {
        session.exchanges.push({ heard, present, memories: [], said: null });
      }
      session.at = deps.now();
      run(session, data.turn);
    } else if (type === "coen.done") {
      const msg = coenDoneSchema.safeParse(raw);
      if (!msg.success) return;
      const session = sessions.get(key(event.serverId, msg.data.data.session));
      if (!session) return;
      deps.log(`[coen] talk over server=${event.serverId} session=${session.id} reason=${msg.data.data.reason}`);
      end(session, msg.data.data.reason !== "shutdown");
    } else if (type === "coen.killed") {
      const msg = coenKilledSchema.safeParse(raw);
      if (!msg.success) return;
      const killer = { uuid: msg.data.player.uuid.toLowerCase(), name: msg.data.player.name };
      deps.log(`[coen] killed by ${killer.name} server=${event.serverId}${msg.data.data.village ? ` in ${msg.data.data.village}` : ""}`);
      void deps.memory.killed(event.serverId, killer).catch((err) => deps.log(`[coen] kill not saved: ${err instanceof Error ? err.message : String(err)}`));
    }
  });

  return {
    /** The line he is saying (or just said) in a talk, for the echo check of what microphones pick up. */
    speakingLine(serverId: string, session: string): string | null {
      const s = sessions.get(key(serverId, session));
      if (!s) return null;
      return (s.exchanges.at(-1)?.said ?? s.exchanges.at(-2)?.said ?? s.greeting)?.speech ?? null;
    },
  };
}

export type CoenDirector = ReturnType<typeof createCoenDirector>;
