import { WIZARD_HEARING } from "@repo/schemas/minecraft/wizard";
import type { MinecraftBridge, OtherMessage } from "../bridge";
import type { WizardStt, SttSession } from "./stt";

// The Wizard's ears: what players near a listening Wizard say into their Simple
// Voice Chat microphone. The mod streams each utterance as wizard.hear pieces
// (16 kHz PCM); each utterance gets its own speech-to-text session, and when it
// ends the text, cleaned up, goes back to the mod as wizard.heard. The mod then
// treats it as a line said to him, like chat, so turns, caps and fair play stay
// where they are. Audio is never stored; only the text goes on.

export interface WizardHearingEvent {
  serverId: string;
  requestId: string;
  stage: "heard_voice" | "voice_dropped";
  speaker: string;
  message?: string;
  /** Milliseconds from the end of the utterance to its text. */
  ms?: number;
  detail?: string;
}

export interface WizardHearingDeps {
  bridge: Pick<MinecraftBridge, "tap" | "send" | "state">;
  /** Null without an ElevenLabs key, or switched off: utterances are dropped. */
  stt: WizardStt | null;
  /** Utterances transcribed per server per rolling hour. */
  hourlyLimit: number;
  /** Sessions open at once, over all servers (ElevenLabs limits concurrency per account). */
  maxConcurrent?: number;
  /** A session with no new piece for this long is dropped (ms); 20 s if not set. */
  idleMs?: number;
  now: () => number;
  log: (message: string) => void;
  report: (event: WizardHearingEvent) => void;
  /** What he is saying right now (null: he is quiet), to tell his own voice in a microphone from real words. */
  speakingLine?: (serverId: string, requestId: string) => string | null;
  /** Someone talked over him: he stops. True when he was talking. */
  interrupt?: (serverId: string, requestId: string, by: string) => boolean;
  /** Another character's ears (AI Coen): his own message names, name and language. Not set: the Wizard's. */
  dialect?: HearingDialect;
}

/** How a character's ears talk to the mod. `requestId` is whatever names the talk (the Wizard's request, Coen's session). */
export interface HearingDialect {
  /** The mod's audio pieces and its "the talk is over". */
  hear: string;
  done: string;
  /** The key in their data that names the talk. */
  id: "request_id" | "session";
  /** His name, for the speech-to-text to listen for. */
  keyterm: string;
  /** A transcript as a line for him, or null when nothing worth hearing is left. */
  clean(raw: string): string | null;
  /** The message that carries the text back. */
  heard(u: { requestId: string; uuid: string; utterance: number; text: string }): OtherMessage;
}

/** Things speech-to-text "hears" in silence and noise; a line that is only this is dropped. */
const HALLUCINATIONS = new Set(["thanks for watching", "thank you for watching", "please subscribe", "you", "um", "uh", "hmm", "mm", "ah", "oh"]);
/** Misheard names for him, whole words. */
const NAME_FIXES: Array<[RegExp, string]> = [[/\b(lizard|wizzard|wizzered|wizard's|wizered|whizzard|wisard)\b/gi, "Wizard"]];
/** Sound tags some models write ("(laughs)", "[music]"). */
const SOUND_TAGS = /[([][^)\]]{0,40}[)\]]/g;
const MAX_TEXT = 256;
const HOUR_MS = 60 * 60 * 1000;
const BYTES_PER_SECOND = WIZARD_HEARING.sampleRate * 2;

/** A transcript as a line for him: cleaned, his name fixed, capped. Null when nothing worth hearing is left. */
export function cleanHeard(raw: string): string | null {
  let text = raw.replace(SOUND_TAGS, " ").replace(/\s+/g, " ").trim();
  for (const [pattern, fix] of NAME_FIXES) text = text.replace(pattern, fix);
  const bare = text.toLowerCase().replace(/[^\p{L}\p{N}' ]/gu, "").replace(/\s+/g, " ").trim();
  if (!bare || HALLUCINATIONS.has(bare)) return null;
  // One word is a cough, a laugh or a filler, unless it is to him ("Wizard!") or a real word that stands alone
  const words = bare.split(" ");
  if (words.length < 2 && !/^(wizard|help|hello|hey|hi|yes|no|please|sorry|thanks|stop|why|what|where|how|who)$/.test(bare)) return null;
  if (text.length > MAX_TEXT) text = `${text.slice(0, MAX_TEXT - 3).trimEnd()}...`;
  return text;
}

/** Lower-case words, apostrophes kept. */
function words(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}' ]/gu, " ")
    .split(/\s+/)
    .filter(Boolean);
}

/** Words of `heard` that are not in his line `line`: what a microphone picked up that he did not say himself. */
export function newWords(heard: string, line: string): string[] {
  const his = new Set(words(line));
  return words(heard).filter((w) => !his.has(w));
}

/** Mostly his own words: his voice from someone's speakers, back in through their microphone. */
export function isEcho(heard: string, line: string): boolean {
  const all = words(heard);
  if (!all.length) return false;
  return newWords(heard, line).length / all.length < 0.3;
}

/**
 * Real words over his voice: two new ones that are a fair part of what was heard (an echo with a mishearing or
 * two stays below that), or three new ones whatever came before them.
 */
export function isBargeIn(partial: string, line: string): boolean {
  const all = words(partial);
  const fresh = newWords(partial, line);
  return fresh.length >= 3 || (fresh.length >= 2 && fresh.length / all.length >= 0.3);
}

interface Utterance {
  serverId: string;
  requestId: string;
  uuid: string;
  name: string;
  utterance: number;
  /** It started while he was talking: it may be his own echo, or someone talking over him. */
  duringSpeech: boolean;
  /** What he was saying while it was said (the latest seen), for the echo check at the end. */
  line: string | null;
  /** It already stopped him. */
  cut: boolean;
  /** Null: dropped (over a limit); its pieces are ignored until the end. */
  session: SttSession | null;
  bytes: number;
  idle: ReturnType<typeof setTimeout> | null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function createWizardHearing(deps: WizardHearingDeps) {
  const open = new Map<string, Utterance>();
  const spent = new Map<string, number[]>();
  const maxConcurrent = deps.maxConcurrent ?? 4;
  const idleMs = deps.idleMs ?? 20_000;

  const live = () => [...open.values()].filter((u) => u.session !== null).length;

  function spend(serverId: string): boolean {
    const now = deps.now();
    const times = (spent.get(serverId) ?? []).filter((t) => now - t < HOUR_MS);
    spent.set(serverId, times);
    if (times.length >= deps.hourlyLimit) return false;
    times.push(now);
    return true;
  }

  function drop(key: string): void {
    const u = open.get(key);
    if (!u) return;
    if (u.idle) clearTimeout(u.idle);
    u.session?.abort();
    open.delete(key);
  }

  function keyterms(serverId: string): string[] {
    const names = [...(deps.bridge.state(serverId)?.online.values() ?? [])];
    return [deps.dialect?.keyterm ?? "Wizard", ...names].slice(0, 50);
  }

  /** A new utterance: a session if the limits allow, else a dropped one (so its pieces are ignored quietly). */
  function start(key: string, base: Omit<Utterance, "session" | "bytes" | "idle" | "line" | "cut">): Utterance {
    let session: SttSession | null = null;
    let why = "";
    const u: Utterance = { ...base, session: null, bytes: 0, idle: null, line: null, cut: false };
    if (!deps.stt) why = "no speech-to-text (ELEVENLABS_API_KEY or WIZARD_STT_ENABLED)";
    else if (live() >= maxConcurrent) why = `${maxConcurrent} people talking at once already`;
    else if (!spend(base.serverId)) why = `hourly limit of ${deps.hourlyLimit} utterances reached`;
    else session = deps.stt.open(keyterms(base.serverId), base.duringSpeech ? (partial) => overHim(u, partial) : undefined);
    u.session = session;
    deps.log(`[wizard] hearing ${base.name} utterance ${base.utterance}${base.duringSpeech ? ` over his voice (he is saying: ${deps.speakingLine?.(base.serverId, base.requestId) === null ? "nothing" : "a line"})` : ""}${why ? ` — dropped: ${why}` : ""}`);
    open.set(key, u);
    if (why) deps.report({ serverId: u.serverId, requestId: u.requestId, stage: "voice_dropped", speaker: u.name, detail: why });
    return u;
  }

  /** While he talks, what someone says so far: his own echo is nothing; real words stop him. */
  function overHim(u: Utterance, partial: string): void {
    const line = deps.speakingLine?.(u.serverId, u.requestId) ?? null;
    if (line !== null) u.line = line;
    if (u.cut || line === null || !deps.interrupt) return;
    if (!isBargeIn(partial, line)) {
      deps.log(`[wizard] over him, not yet: "${partial.slice(0, 60)}" (${newWords(partial, line).length} new words)`);
      return;
    }
    u.cut = deps.interrupt(u.serverId, u.requestId, u.name);
    if (u.cut) deps.log(`[wizard] ${u.name} talked over him: "${partial.slice(0, 80)}"`);
  }

  async function end(key: string, u: Utterance, looking: boolean | undefined): Promise<void> {
    open.delete(key);
    if (u.idle) clearTimeout(u.idle);
    if (!u.session) return;
    const started = deps.now();
    const seconds = (u.bytes / BYTES_PER_SECOND).toFixed(1);
    let raw: string;
    try {
      raw = await u.session.finish();
    } catch (err) {
      deps.report({ serverId: u.serverId, requestId: u.requestId, stage: "voice_dropped", speaker: u.name, detail: `${err instanceof Error ? err.message : String(err)} (${seconds} s)` });
      return;
    }
    const ms = deps.now() - started;
    // His own voice from someone's speakers: not a line for him (unless it stopped him: then it was real)
    const line = u.duringSpeech ? (deps.speakingLine?.(u.serverId, u.requestId) ?? u.line) : null;
    if (line !== null && !u.cut && raw && isEcho(raw, line)) {
      deps.report({ serverId: u.serverId, requestId: u.requestId, stage: "voice_dropped", speaker: u.name, ms, detail: `his own echo: "${raw.slice(0, 60)}" (${seconds} s)` });
      return;
    }
    const text = (deps.dialect?.clean ?? cleanHeard)(raw);
    if (!text) {
      deps.report({ serverId: u.serverId, requestId: u.requestId, stage: "voice_dropped", speaker: u.name, ms, detail: `${raw ? `noise: "${raw.slice(0, 60)}"` : "nothing said"} (${seconds} s)` });
      return;
    }
    const sent = deps.bridge.send(
      u.serverId,
      deps.dialect
        ? deps.dialect.heard({ requestId: u.requestId, uuid: u.uuid, utterance: u.utterance, text })
        : { type: "wizard.heard", request_id: u.requestId, player_uuid: u.uuid, utterance: u.utterance, text, ...(looking !== undefined ? { looking } : {}) },
    );
    deps.report({ serverId: u.serverId, requestId: u.requestId, stage: sent ? "heard_voice" : "voice_dropped", speaker: u.name, message: text, ms, detail: `${seconds} s${sent ? "" : ", the server is gone"}` });
  }

  deps.bridge.tap((event) => {
    if (event.kind === "disconnect") {
      for (const [key, u] of open) if (u.serverId === event.serverId) drop(key);
      return;
    }
    if (event.kind !== "in") return;
    const hearType = deps.dialect?.hear ?? "wizard.hear";
    const doneType = deps.dialect?.done ?? "wizard.done";
    const hear = event.raw.includes(`"${hearType}"`);
    if (!hear && !event.raw.includes(`"${doneType}"`)) return;
    let msg: {
      type?: unknown;
      player?: { name?: unknown; uuid?: unknown };
      data?: { request_id?: unknown; session?: unknown; utterance?: unknown; seq?: unknown; pcm?: unknown; end?: unknown; looking?: unknown; during_speech?: unknown };
    };
    try {
      msg = JSON.parse(event.raw);
    } catch {
      return;
    }
    const requestId = msg.data?.[deps.dialect?.id ?? "request_id"];
    if (typeof requestId !== "string" || !requestId) return;
    // The visit is over: whatever is still being said to him is never heard
    if (msg.type === doneType) {
      for (const [key, u] of open) if (u.serverId === event.serverId && u.requestId === requestId) drop(key);
      return;
    }
    if (msg.type !== hearType) return;
    const uuid = typeof msg.player?.uuid === "string" ? msg.player.uuid.toLowerCase() : "";
    const utterance = msg.data?.utterance;
    if (!UUID.test(uuid) || typeof utterance !== "number" || !Number.isInteger(utterance) || utterance < 0) return;
    const name = typeof msg.player?.name === "string" ? msg.player.name.slice(0, 32) : "someone";
    const key = `${event.serverId}|${requestId}|${uuid}|${utterance}`;
    // A newer utterance from the same player ends any older one they left open
    for (const [other, u] of open) {
      if (other !== key && u.serverId === event.serverId && u.uuid === uuid && u.utterance < utterance) drop(other);
    }
    const u = open.get(key) ?? start(key, { serverId: event.serverId, requestId, uuid, name, utterance, duringSpeech: msg.data?.during_speech === true });
    const pcm = typeof msg.data?.pcm === "string" && msg.data.pcm ? Buffer.from(msg.data.pcm, "base64") : null;
    if (pcm && u.session) {
      // Never more than an utterance can be, whatever the mod sends
      if (u.bytes + pcm.length <= (WIZARD_HEARING.maxSeconds + 1) * BYTES_PER_SECOND) {
        u.session.push(new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength));
        u.bytes += pcm.length;
      }
    }
    if (msg.data?.end === true) {
      void end(key, u, typeof msg.data.looking === "boolean" ? msg.data.looking : undefined).catch((err) =>
        deps.log(`[wizard] hearing failed: ${err instanceof Error ? err.message : String(err)}`),
      );
      return;
    }
    if (u.idle) clearTimeout(u.idle);
    u.idle = setTimeout(() => drop(key), idleMs);
  });

  return {
    /** Whether he can hear voices at all (for the dev console's status line). */
    status(): { voice: boolean; open: number } {
      return { voice: deps.stt !== null, open: live() };
    },
  };
}

export type WizardHearing = ReturnType<typeof createWizardHearing>;
