import type { ActionTrigger } from "@repo/schemas/minecraft/actions";
import { WIZARD_DEBUG_MAX, WIZARD_WORK_SAY_MAX } from "@repo/schemas/minecraft/bridge";
import { WIZARD_MOODS, WIZARD_OCCASIONS, WIZARD_SOUNDS, WIZARD_WORK_QUESTION_MAX, WIZARD_WORK_REPORT_MAX, wizardMountSchema, wizardPlayerViewSchema, wizardStreamId, type WizardMood, type WizardOccasion, type WizardSkill, type WizardSound } from "@repo/schemas/minecraft/wizard";
import type { MinecraftBridge } from "../bridge";
import type { WizardAction, WizardActionResult } from "@repo/schemas/minecraft/wizard";
import { speechCap, WIZARD_TEMPERS, type WizardAnswer, type WizardBrain, type WizardLookup, type WizardSkillRun, type WizardWorkAsk, type WizardContext, type WizardExchange, type WizardHeardLine, type WizardMemory, type WizardSaid, type WizardTemper } from "./brain";
import { BASIC_MATERIALS, BASIC_TOOLS, BASICS_PER_GIFT, BASICS_PER_VISIT, FAIR_FOOD, fairActions, FOOD_PER_GIFT, FOOD_PER_VISIT, PLACES_PER_VISIT, TOOLS_PER_VISIT } from "./fairness";
import { journalText, MAX_NOTED_PLAYERS, memoryText, type WizardNote, type WizardNotesStore } from "./notes";
import { pcmBase64, type WizardTts } from "./tts";
import type { LiveTts } from "./tts-ws";

// The Wizard's director. A wizard.ask trigger goes out (a redeem or the dev
// console); once the mod answers ok, he is standing next to the streamer,
// pondering. Then we ask the brain what he says, send it as wizard.perform,
// and stream his voice as audio.chunk frames. After that he stays a while:
// what players near him say in Minecraft chat arrives as wizard.chat, and we
// answer each with another wizard.perform for that turn, the conversation so
// far going to the brain each time. The visit ends with wizard.done, which
// also settles the redeem (redemptions.ts).
//
// When we can't answer (switched off, no key, spend cap, the brain failed) he
// gives up: on the first answer the mod shrugs, vanishes and reports
// completed=false so the redeem is refunded; later in the conversation he
// just takes his leave.
//
// After each line the mod reports how its actions went (wizard.result). When
// some failed (a command's syntax, a rule), the brain gets one try to repair
// them, sent as wizard.act; the results go into the conversation either way.
//
// Three things are decided here and not by the brain. What he does passes
// through fairness.ts first (a little food, no gear: the server is shared by
// streamers); what it refuses goes into the conversation as failed results.
// He only attacks when he is furious at someone he was already angry at in an
// earlier line, so there is always a warning first. And he remembers: what he
// noted about a player in earlier visits goes into the prompt when he meets
// them, and when the visit ends the brain adds a journal entry (notes.ts).

/** What the dev console hears about one visit. */
export interface WizardEvent {
  serverId: string;
  at: string;
  requestId: string;
  viewer: string;
  stage:
    | "asked"
    | "heard"
    | "noticed"
    | "lookup"
    | "ignored"
    | "overheard"
    | "answered"
    | "speaking"
    | "spoken"
    | "results"
    | "repaired"
    | "remembered"
    | "gave_up"
    | "error"
    | "heard_voice"
    | "voice_dropped"
    | "interrupted"
    | "work"
    | "skill";
  /** 0: the viewer's question; 1 and up: a chat line he replies to. */
  turn: number;
  question?: string;
  /** Who said the chat line he heard. */
  speaker?: string;
  message?: string;
  speech?: string;
  actions?: WizardAction[];
  results?: WizardActionResult[];
  mood?: string;
  sound?: string;
  /** How angry he is at whoever he answered. */
  temper?: string;
  /** Milliseconds since this turn started: the brain's answer, or the first audio. */
  ms?: number;
  detail?: string;
}

export interface WizardDirectorDeps {
  bridge: Pick<MinecraftBridge, "tap" | "send" | "state">;
  /** Null without an Anthropic key: every visit gives up. */
  brain: WizardBrain | null;
  /** Null without an ElevenLabs key: he answers in chat only. */
  tts: WizardTts | null;
  /**
   * His voice while the answer is still being written (the ElevenLabs WebSocket); null: the whole answer first, then
   * the voice (`tts`).
   */
  liveTts?: LiveTts | null;
  /** Null: he remembers nobody between visits. */
  notes: WizardNotesStore | null;
  enabled: boolean;
  /** Brain calls (answers and chat replies) per server per rolling hour. 0 = none. */
  hourlyLimit: number;
  /** He hears players' microphones (hearing.ts is wired); only for the status line. */
  hears?: boolean;
  /** How long a lookup may wait for the mod's answer (ms); 5000 if not set. */
  lookupTimeoutMs?: number;
  /** How long any skill of his body may take before the work goes on without its result (ms); per skill (SKILL_TIMEOUT_MS) if not set. */
  skillTimeoutMs?: number;
  /** How long his work waits for a player's answer to its question (ms); ASK_TIMEOUT_MS if not set. */
  askTimeoutMs?: number;
  now: () => number;
  log: (message: string) => void;
}

/** What he says when he can't answer the viewer's question. The mod refunds the redeem. */
export const GIVE_UP_LINE = "Hmm... my crystal ball is cloudy today. Ask me again later!";
/** What he says when he can't go on talking. He leaves; the redeem still counts. */
export const LEAVE_LINE = "Alas, my magic grows weary. Farewell, friends!";

/** Asked triggers we remember while waiting for their action.result. */
const MAX_ASKED = 200;
const ASKED_TTL_MS = 60_000;
/** A visit we never heard wizard.done for is forgotten after this. */
const VISIT_TTL_MS = 15 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

/** "place cobblestone ×22, place oak_door, scan": a turn's steps, alike ones counted together. */
export function summarizeSteps(steps: string[]): string {
  const counts = new Map<string, number>();
  for (const step of steps) {
    // Same skill and same thing (the coordinates differ): one entry
    const key = step.split(" ").slice(0, 2).join(" ");
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...counts].map(([key, n]) => (n > 1 ? `${key} ×${n}` : key)).join(", ").slice(0, 300) || "none";
}

/** Test mode: what of an event goes to the testers' chat (what he decided, plans, and what went wrong), or null. */
export function debugLine(e: Omit<WizardEvent, "at">): string | null {
  const detail = e.detail ?? "";
  switch (e.stage) {
    case "answered":
    case "ignored": {
      if (!e.actions?.length) return null;
      const what = e.actions.map((a) => {
        switch (a.type) {
          case "command": return `/${a.command}`;
          case "mod_action": return `${a.action}`;
          case "place": return `place ${a.block}`;
          case "move": return `move ${a.mode}`;
          case "spell": return `spell ${a.id}`;
          default: return a.type;
        }
      });
      return `decided: ${what.join("; ")}${e.temper && e.temper !== "calm" ? ` (temper ${e.temper})` : ""}`;
    }
    case "work":
      return `work ${detail}`;
    case "skill":
      // Every errand, and every step that went wrong; the plain steps are in the turn's plan line
      return /^(gather|craft|smelt|hunt)\(/.test(detail) || / (failed|cut short):/.test(detail) ? `step ${detail}` : null;
    case "results": {
      const bad = (e.results ?? []).filter((r) => !r.ok);
      return bad.length ? `refused/failed: ${bad.map((r) => `${r.type}${r.message ? ` (${r.message})` : ""}`).join("; ")}` : null;
    }
    case "lookup":
    case "repaired":
    case "gave_up":
    case "error":
      return `${e.stage}: ${detail}`;
    default:
      return null;
  }
}
/**
 * How long the brain waits for one skill of his body (ms), a little past what the mod itself allows the job: the
 * errands (gather digs many blocks, smelt cooks at a furnace's pace) take minutes, a block or a look much less.
 */
/** How long his work waits for the answer to a question it asked (he says it first, which takes a few seconds). */
export const ASK_TIMEOUT_MS = 75_000;

export const SKILL_TIMEOUT_MS: Partial<Record<WizardSkill, number>> & { default: number } = { default: 90_000, gather: 200_000, smelt: 200_000, hunt: 200_000, craft: 60_000, dig: 120_000 };

/** A player he deals with in a visit, and what he remembers of them. */
interface VisitPlayer {
  uuid: string;
  name: string;
  /** His note from before this visit; null: none yet; undefined: not read (yet), or reading failed. */
  note: WizardNote | null | undefined;
  /** The note was asked for, so the player got their <memory> (or never will). */
  recalled: boolean;
  /** He said or did something about them this visit: worth a note afterwards. */
  dealt: boolean;
  /** The name they asked to be called this visit (it replaces the one in the note). */
  callName?: string;
  /** This visit's tally, added to the note's totals afterwards. Hits come from the mod's counts. */
  attacks: number;
  food: number;
  slew: number;
  spared: number;
}

interface Visit {
  serverId: string;
  question: string;
  /** Summoned in the game (no viewer, no redeem): whom he came to, and what he saw. */
  summonedBy?: string;
  arrivedContext?: WizardContext;
  /** Why he came in game (summon, or a welcome); absent for a redeem. */
  occasion?: WizardOccasion;
  /** The viewer whose redeem brought him in game (crater_repair: who dropped the rocket). */
  redeemer?: string;
  viewer: string;
  playerUuid: string;
  at: number;
  exchanges: WizardExchange[];
  /** His last line, which the next chat line answers, and how its actions went. */
  last: WizardSaid | null;
  lastTurn: number;
  lastResults: WizardActionResult[];
  /** Turns whose failed actions were repaired already (once each). */
  repaired: Set<number>;
  /** The voice of the turn being spoken; aborting stops it. */
  controller: AbortController | null;
  /** Players he deals with, by name. */
  players: Map<string, VisitPlayer>;
  /** What he remembers of the player he visits, for the first message. */
  memory?: WizardMemory;
  /** His temper toward each one he answered, as of his last line to them. */
  tempers: Map<string, WizardTemper>;
  /** Pieces of food he may still give this visit. */
  foodLeft: number;
  /** The starter kit: basic materials he may still give, tools he gave, furniture he may still set down. */
  basicsLeft: number;
  toolsGiven: Set<string>;
  placesLeft: number;
  /** How often each player hit him this visit, by uuid, as the mod last counted. */
  hits: Map<string, { name: string; count: number }>;
  /** Memories whose exchange was trimmed from the conversation; they move to the first message. */
  carried: WizardMemory[];
  /** The line he is saying right now (for echo checks and interruptions); null when he is quiet. */
  speaking: Speaking | null;
  /** Who cut off his last line (talked over him, or hit him while he spoke). */
  cutBy?: string;
  /** The work he is on with his body (the work action); aborting drops it. */
  work: VisitWork | null;
}

/** A piece of work under way, and the question it waits on for a player's answer, if any. */
interface VisitWork {
  controller: AbortController;
  goal: string;
  asking?: {
    /** Whose answer counts (any player's when absent). */
    player?: string;
    question: string;
    /** He noticed the question (wizard.observe work_ask): what is said from now on is the answer. */
    posed: boolean;
    answer(text: string): void;
  };
}

/** Actions that give him something else to do with his legs: they end the work he was on. */
const TASK_ACTIONS: ReadonlySet<WizardAction["type"]> = new Set(["move", "guard", "ride", "attack", "blast", "leave"]);

/** A line being spoken: what of it went to the voice so far, how far it got, and how to stop it. */
interface Speaking {
  turn: number;
  text(): string;
  /** By the voice's alignment: what was said in the first `ms` of the audio; null without alignment. */
  spokenBy(ms: number): string | null;
  /** When the first audio went to the mod (deps.now()); null before. */
  firstAudioAt: number | null;
  /**
   * When his voice is done playing in the game (deps.now() time); null while it still streams. The audio reaches the
   * mod faster than it plays, so he is still talking well after the last piece went out.
   */
  until: number | null;
  mood: WizardMood;
  stop(): void;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** The parts of a visit that start the same for a redeem and a summon. */
function freshVisit(): Pick<Visit, "exchanges" | "last" | "lastTurn" | "lastResults" | "repaired" | "controller" | "players" | "tempers" | "foodLeft" | "basicsLeft" | "toolsGiven" | "placesLeft" | "hits" | "carried" | "speaking" | "work"> {
  return {
    exchanges: [], last: null, lastTurn: 0, lastResults: [], repaired: new Set(), controller: null, players: new Map(), tempers: new Map(),
    foodLeft: FOOD_PER_VISIT, basicsLeft: BASICS_PER_VISIT, toolsGiven: new Set(), placesLeft: PLACES_PER_VISIT, hits: new Map(), carried: [], speaking: null, work: null,
  };
}

/** What a visit's fair play still allows (food, the starter kit, furniture). */
function allowance(visit: Visit) {
  return { foodLeft: visit.foodLeft, basicsLeft: visit.basicsLeft, toolsGiven: visit.toolsGiven, placesLeft: visit.placesLeft };
}

/** Counts what fair play let through against the visit's allowance. */
function spendAllowance(visit: Visit, fair: { food: number; basics: number; tools: string[]; places: number }): void {
  visit.foodLeft -= fair.food;
  visit.basicsLeft -= fair.basics;
  for (const tool of fair.tools) visit.toolsGiven.add(tool);
  visit.placesLeft -= fair.places;
}

/** About how fast he speaks, to guess how far he got when the voice has no alignment (characters per second). */
const CHARS_PER_SECOND = 15;
/** How long an interruption waits for the mod to say how much of his voice played. */
const INTERRUPTED_WAIT_MS = 1_000;

/** Speech for the voice, capped at `room` characters: cut at a word boundary, so he never says half a word. */
function fit(text: string, room: number): string {
  if (text.length <= room) return text;
  const cut = text.slice(0, room);
  const space = cut.lastIndexOf(" ");
  return space > 0 ? cut.slice(0, space) : cut;
}

/** The world context a wizard.chat carries, loosely checked. */
/** The mod's exact hit counts for this visit; anything malformed is dropped. */
function hitsOf(raw: unknown): Array<{ name: string; uuid: string; count: number }> {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((h): h is { name: string; uuid: string; count: number } =>
      typeof h?.name === "string" && typeof h?.uuid === "string" && UUID.test(h.uuid.toLowerCase()) && Number.isInteger(h?.count) && h.count > 0,
    )
    .slice(0, 50)
    .map((h) => ({ name: h.name.slice(0, 32), uuid: h.uuid.toLowerCase(), count: Math.min(h.count, 100_000) }));
}

/** The rift dimension, as the mod words a player's whereabouts ("streamwizard rifts, plains, y 64, day"). */
const HOLLOW_WHERE = /^streamwizard rifts\b/i;

/** The occasion from wizard.arrive, if it is one we know (an unknown, newer one counts as a summon). */
function occasionOf(raw: unknown): WizardOccasion | undefined {
  return typeof raw === "string" && (WIZARD_OCCASIONS as readonly string[]).includes(raw) ? (raw as WizardOccasion) : undefined;
}

function contextOf(data: { nearby?: unknown; task?: unknown; hostiles?: unknown; player?: unknown; hits?: unknown; mount?: unknown } | undefined): WizardContext | undefined {
  if (!data) return undefined;
  const context: WizardContext = {};
  if (Array.isArray(data.nearby)) {
    context.nearby = data.nearby
      .filter((p): p is { name: string; distance: number } => typeof p?.name === "string" && typeof p?.distance === "number")
      .slice(0, 20)
      .map((p) => ({ name: p.name.slice(0, 32), distance: p.distance }));
  }
  if (typeof data.task === "string") context.task = data.task.slice(0, 64);
  if (typeof data.hostiles === "number") context.hostiles = data.hostiles;
  const mount = wizardMountSchema.safeParse(data.mount);
  if (mount.success) context.mount = mount.data;
  const player = wizardPlayerViewSchema.safeParse(data.player);
  if (player.success) context.player = player.data;
  const hits = hitsOf(data.hits);
  if (hits.length) context.hits = hits.map(({ name, count }) => ({ name, count }));
  return context;
}

/** At most one step up from `before` (calm when none yet); any step down. */
export function stepped(before: WizardTemper | undefined, wanted: WizardTemper): WizardTemper {
  const from = WIZARD_TEMPERS.indexOf(before ?? "calm");
  const to = WIZARD_TEMPERS.indexOf(wanted);
  return WIZARD_TEMPERS[Math.min(to, from + 1)]!;
}

/** Whom a reply is to: the speaker `to` names (case aside) if they spoke in this batch, else the first speaker. */
export function answeredOf(heard: WizardExchange["heard"], to: string | undefined): string {
  if (!to) return heard.speaker;
  const wanted = to.toLowerCase();
  const speakers = [heard.speaker, ...(heard.others ?? []).map((o) => o.speaker)];
  return speakers.find((name) => name.toLowerCase() === wanted) ?? heard.speaker;
}

/** The lines of a wizard.chat batch, loosely checked: name, uuid, message, and how it was said. */
function linesOf(raw: unknown): Array<{ name: string; uuid: string; message: string; voice: boolean; looking?: boolean }> {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((l): l is { name: string; uuid: string; message: string; voice?: unknown; looking?: unknown } =>
      typeof l?.name === "string" && typeof l?.uuid === "string" && typeof l?.message === "string" && l.message.trim().length > 0,
    )
    .slice(0, 6)
    .map((l) => ({
      name: l.name.slice(0, 32),
      uuid: l.uuid,
      message: l.message.slice(0, 256),
      voice: l.voice === true,
      ...(typeof l.looking === "boolean" ? { looking: l.looking } : {}),
    }));
}

function resultsOf(raw: unknown): WizardActionResult[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((r): r is { type: string; ok: boolean; message?: unknown } => typeof r?.type === "string" && typeof r?.ok === "boolean")
    .slice(0, 8)
    .map((r) => ({ type: r.type.slice(0, 32), ok: r.ok, ...(typeof r.message === "string" ? { message: r.message.slice(0, 512) } : {}) }));
}

export function createWizardDirector(deps: WizardDirectorDeps) {
  const listeners = new Set<(event: WizardEvent) => void>();
  const asked = new Map<string, Visit>();
  /** Visits under way (the mod said ok), by request id, until wizard.done. */
  const visits = new Map<string, Visit>();
  /** Per server, when each brain call was made (the hourly cap). */
  const spent = new Map<string, number[]>();
  /** Servers in test mode (/sw testmode on, the mod's wizard.mode): no refusing, temper, fights, gift limits or hourly cap. */
  const testServers = new Set<string>();
  const testing = (serverId: string) => testServers.has(serverId);

  /** The line he is saying in the game right now, if any (its voice may be sent already but still playing). */
  function talkingNow(visit: Visit): Speaking | null {
    const live = visit.speaking;
    if (!live) return null;
    if (live.until !== null && deps.now() >= live.until) {
      visit.speaking = null;
      return null;
    }
    return live;
  }

  /** Interruptions waiting for the mod's wizard.interrupted (how much of his voice played), by request id and turn. */
  const cutWaits = new Map<string, (playedMs: number | null) => void>();

  /**
   * Someone talked over him (hearing.ts heard real words, not his own echo): his voice stops now, and the
   * conversation keeps what he got out, ending in "—", so his next line can react to being cut off. A line whose
   * answer was still being written is dropped; what it would have done is never done.
   */
  function interrupt(serverId: string, requestId: string, by: string, from?: { playedMs: number; reason: string }): boolean {
    const visit = visits.get(requestId);
    const live = visit ? talkingNow(visit) : null;
    if (!visit || visit.serverId !== serverId || !live) return false;
    visit.speaking = null;
    visit.cutBy = by;
    const turn = live.turn;
    visit.controller?.abort();
    live.stop();
    // The mod cut him off itself (he was hit): it already stopped and said how far he got
    if (from) {
      const prev = visit.lastTurn === turn ? visit.last : null;
      const said = (live.spokenBy(from.playedMs) ?? live.text().slice(0, Math.round((from.playedMs / 1000) * CHARS_PER_SECOND))).trim() || "...";
      visit.last = { speech: `${said}—`, mood: prev?.mood ?? live.mood, temper: prev?.temper ?? "calm", actions: [], interrupted: true, interruptedBy: by };
      visit.lastTurn = turn;
      visit.lastResults = prev?.actions.length ? [{ type: "interrupted", ok: false, message: "you were cut off before you could do it" }] : [];
      emit({ serverId, requestId, viewer: visit.viewer, turn, stage: "interrupted", speaker: by, speech: visit.last.speech, detail: `${from.reason}, ${from.playedMs} ms played` });
      return true;
    }
    deps.bridge.send(serverId, { type: "wizard.interrupt", request_id: requestId, turn, ...(/^[A-Za-z0-9_]{1,16}$/.test(by) ? { by } : {}) });
    // What he got out: first a guess from the time his voice has been playing, then the mod's exact count
    const full = live.text();
    const guess = (playedMs: number) => live.spokenBy(playedMs) ?? full.slice(0, Math.round((playedMs / 1000) * CHARS_PER_SECOND));
    const prev = visit.lastTurn === turn ? visit.last : null;
    const record = (said: string, how: string) => {
      const cut = said.trim() || "...";
      visit.last = { speech: `${cut}—`, mood: prev?.mood ?? live.mood, temper: prev?.temper ?? "calm", actions: [], interrupted: true, interruptedBy: by };
      visit.lastTurn = turn;
      visit.lastResults = prev?.actions.length ? [{ type: "interrupted", ok: false, message: "you were cut off before you could do it" }] : [];
      emit({ serverId, requestId, viewer: visit.viewer, turn, stage: "interrupted", speaker: by, speech: visit.last.speech, detail: how });
    };
    record(guess(live.firstAudioAt === null ? 0 : Math.max(0, deps.now() - live.firstAudioAt)), "by the clock");
    const key = `${requestId}:${turn}`;
    const timer = setTimeout(() => cutWaits.get(key)?.(null), INTERRUPTED_WAIT_MS);
    cutWaits.set(key, (playedMs) => {
      clearTimeout(timer);
      cutWaits.delete(key);
      // Still his last line (nothing newer came meanwhile): the exact cut replaces the guess
      if (playedMs !== null && visit.lastTurn === turn && visit.last?.interrupted) record(guess(playedMs), `${playedMs} ms played`);
    });
    return true;
  }

  /** Lookups waiting for the mod's wizard.lookup_result, by call_id. */
  const lookups = new Map<string, { serverId: string; requestId: string; finish: (ok: boolean, text: string) => void }>();
  let lookupSeq = 0;

  /**
   * His crystal ball for one answer: each lookup goes to the mod as wizard.lookup and resolves with its answer, or
   * with why there is none (no answer in time, the server is gone, the turn was dropped). Never rejects.
   */
  function lookupFor(requestId: string, visit: Visit, turn: number, controller: AbortController): WizardLookup {
    const base = { serverId: visit.serverId, requestId, viewer: visit.viewer, turn };
    return (tool, args) =>
      new Promise<string>((resolve) => {
        const callId = `lookup-${++lookupSeq}`;
        const started = deps.now();
        const what = `${tool}(${Object.values(args).join(", ")})`;
        let done = false;
        const finish = (ok: boolean, text: string) => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          lookups.delete(callId);
          controller.signal.removeEventListener("abort", dropped);
          emit({ ...base, stage: "lookup", detail: `${what} ${ok ? "ok" : "failed"}: ${text.replace(/\s+/g, " ").slice(0, 2_000)}`, ms: deps.now() - started });
          resolve(ok ? text : `lookup failed: ${text}`);
        };
        const dropped = () => finish(false, "the turn was dropped");
        const timer = setTimeout(() => finish(false, "no answer from the world in time"), deps.lookupTimeoutMs ?? 5_000);
        lookups.set(callId, { serverId: visit.serverId, requestId, finish });
        controller.signal.addEventListener("abort", dropped);
        if (!deps.bridge.send(visit.serverId, { type: "wizard.lookup", request_id: requestId, turn, call_id: callId, tool, args })) finish(false, "the server is gone");
      });
  }

  /** Skills of his body waiting for the mod's wizard.skill_result, by call_id. */
  const skillWaits = new Map<string, { serverId: string; requestId: string; finish: (ok: boolean, text: string, interrupted?: boolean) => void }>();
  let skillSeq = 0;

  /**
   * What fair play makes of handing `count` of `item` to a player: food, basic materials and basic tools within the
   * visit's allowance (the same one his give commands use); anything else only if that player lent it to him, which
   * the mod knows (`lentOnly`).
   */
  function fairGift(visit: Visit, item: string, count: number): { lentOnly: boolean; count?: number; spend: () => void } {
    const lent = { lentOnly: true, spend: () => {} };
    if (testing(visit.serverId)) return { lentOnly: false, spend: () => {} };
    if ((FAIR_FOOD as readonly string[]).includes(item)) {
      const n = Math.min(count, FOOD_PER_GIFT, visit.foodLeft);
      return n > 0 ? { lentOnly: false, count: n, spend: () => void (visit.foodLeft -= n) } : lent;
    }
    if ((BASIC_MATERIALS as readonly string[]).includes(item)) {
      const n = Math.min(count, BASICS_PER_GIFT, visit.basicsLeft);
      return n > 0 ? { lentOnly: false, count: n, spend: () => void (visit.basicsLeft -= n) } : lent;
    }
    if ((BASIC_TOOLS as readonly string[]).includes(item)) {
      const may = !visit.toolsGiven.has(item) && visit.toolsGiven.size < TOOLS_PER_VISIT;
      return may ? { lentOnly: false, count: 1, spend: () => void visit.toolsGiven.add(item) } : lent;
    }
    return lent;
  }

  /**
   * His body for one piece of work: each skill goes to the mod as wizard.skill and resolves with how it went (it may
   * take a minute: he walks and digs), or with why there is no result. Never rejects.
   */
  function skillFor(requestId: string, visit: Visit, turn: number, controller: AbortController, who: string | undefined): WizardSkillRun {
    const base = { serverId: visit.serverId, requestId, viewer: visit.viewer, turn };
    return (skill, input) =>
      new Promise((resolve) => {
        const callId = `skill-${++skillSeq}`;
        const started = deps.now();
        let args = input;
        let gift: ReturnType<typeof fairGift> | null = null;
        if (skill === "give") {
          gift = fairGift(visit, String(args.item ?? ""), typeof args.count === "number" ? args.count : 1);
          if (gift.count !== undefined) args = { ...args, count: gift.count };
        }
        const what = `${skill}(${Object.entries(args).map(([k, v]) => `${k}=${v}`).join(", ")})`;
        let done = false;
        const finish = (ok: boolean, text: string, interrupted = false) => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          skillWaits.delete(callId);
          controller.signal.removeEventListener("abort", dropped);
          if (ok) gift?.spend();
          emit({ ...base, stage: "skill", detail: `${what} ${ok ? "ok" : interrupted ? "cut short" : "failed"}: ${text.replace(/\s+/g, " ").slice(0, 600)}`, ms: deps.now() - started });
          resolve({ ok, text, ...(interrupted ? { interrupted: true } : {}) });
        };
        const dropped = () => finish(false, "the work was dropped", true);
        const timer = setTimeout(() => finish(false, "no word from his body in time; it may still be at it"), deps.skillTimeoutMs ?? SKILL_TIMEOUT_MS[skill] ?? SKILL_TIMEOUT_MS.default);
        skillWaits.set(callId, { serverId: visit.serverId, requestId, finish });
        controller.signal.addEventListener("abort", dropped);
        if (controller.signal.aborted) return dropped();
        const sent = deps.bridge.send(visit.serverId, { type: "wizard.skill", request_id: requestId, call_id: callId, skill, args, ...(who ? { for_player: who } : {}), ...(gift?.lentOnly ? { lent_only: true } : {}) });
        if (!sent) finish(false, "the server is gone", true);
      });
  }

  /**
   * His work asks a player something: the mod lets him notice the question (work_ask), he puts it in his own words,
   * and the next thing that player says afterwards is the answer (the chat handler hands it over). Never rejects.
   */
  function askFor(requestId: string, visit: Visit, work: VisitWork, turn: number): WizardWorkAsk {
    const base = { serverId: visit.serverId, requestId, viewer: visit.viewer, turn };
    return (question, player) =>
      new Promise((resolve) => {
        const asked = question.replace(/[<>]/g, "").replace(/\s+/g, " ").trim().slice(0, WIZARD_WORK_QUESTION_MAX);
        const who = player && /^[A-Za-z0-9_]{1,16}$/.test(player) ? player : undefined;
        const started = deps.now();
        let done = false;
        const finish = (text: string) => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          work.controller.signal.removeEventListener("abort", dropped);
          if (work.asking === pending) delete work.asking;
          emit({ ...base, stage: "work", detail: `question answered: ${text.slice(0, 300)}`, ms: deps.now() - started });
          resolve(text);
        };
        const pending: NonNullable<VisitWork["asking"]> = { ...(who ? { player: who } : {}), question: asked, posed: false, answer: finish };
        const dropped = () => finish("the work was dropped");
        const wait = deps.askTimeoutMs ?? ASK_TIMEOUT_MS;
        const timer = setTimeout(() => finish(`nobody answered within ${Math.round(wait / 1000)} seconds: decide by yourself, and use nothing of the players' things`), wait);
        work.controller.signal.addEventListener("abort", dropped);
        if (work.controller.signal.aborted) return dropped();
        // A question before it was answered: it is dropped for the new one
        work.asking?.answer("(not answered: you asked something else)");
        work.asking = pending;
        emit({ ...base, stage: "work", detail: `asks ${who ?? "anyone"}: ${asked}` });
        const sent = deps.bridge.send(visit.serverId, { type: "wizard.work_ask", request_id: requestId, question: asked, ...(who ? { player: who } : {}) });
        if (!sent) finish("the server is gone: nobody heard the question");
      });
  }

  /**
   * A few words he says aloud while he works: voiced in full first (a short line), then the mod plays it from him
   * with wizard.work_say. Skipped while he talks anyway, or while the last work line is still on its way.
   */
  function sayFor(requestId: string, visit: Visit, work: VisitWork, turn: number): (text: string) => string {
    const base = { serverId: visit.serverId, requestId, viewer: visit.viewer, turn };
    let lines = 0;
    let busyUntil = 0;
    return (text) => {
      const line = text.slice(0, WIZARD_WORK_SAY_MAX);
      const now = deps.now();
      const live = visit.speaking;
      if (live && (live.until === null || live.until > now)) return "not said: he is talking just now";
      if (now < busyUntil) return "not said: he is still saying the last one";
      const streamId = `${requestId}:w${++lines}`;
      // About 15 characters a second, and a little more
      busyUntil = now + 2_000 + Math.round((line.length / 15) * 1000);
      emit({ ...base, stage: "work", detail: `says: ${line}` });
      const send = (withVoice: boolean) => {
        if (visit.work !== work || work.controller.signal.aborted) return;
        deps.bridge.send(visit.serverId, { type: "wizard.work_say", request_id: requestId, text: line, ...(withVoice ? { stream_id: streamId } : {}) });
      };
      const tts = deps.tts;
      if (!tts) {
        send(false);
        return "said";
      }
      const controller = new AbortController();
      const stop = () => controller.abort();
      work.controller.signal.addEventListener("abort", stop, { once: true });
      void speak(base, streamId, tts(line, controller.signal), controller, now)
        .then(() => send(!controller.signal.aborted))
        .catch(() => send(false))
        .finally(() => work.controller.signal.removeEventListener("abort", stop));
      return "said";
    };
  }

  /** Drops the work he is on, if any. */
  function stopWork(visit: Visit): void {
    visit.work?.controller.abort();
    visit.work = null;
  }

  /**
   * He set himself to work (the work action): the brain carries it out with his body's skills, in the background,
   * while he can go on talking. When it is over the mod lets him notice it (wizard.work_done), so he says how it
   * went; work that was cut short (he got something else to do) only leaves a note for his next line.
   */
  function startWork(requestId: string, visit: Visit, turn: number, goal: string, who: string | undefined): void {
    const brain = deps.brain;
    if (!brain?.work) return;
    const base = { serverId: visit.serverId, requestId, viewer: visit.viewer, turn };
    stopWork(visit);
    const controller = new AbortController();
    const work: VisitWork = { controller, goal };
    visit.work = work;
    const started = deps.now();
    emit({ ...base, stage: "work", detail: `started${who ? ` for ${who}` : ""}: ${goal}` });
    const over = (ok: boolean, report: string) => {
      // Replaced by newer work, or the visit is over: nobody to tell
      if (visit.work !== work) return;
      visit.work = null;
      deps.bridge.send(visit.serverId, { type: "wizard.work_done", request_id: requestId, ok, report: report.slice(0, WIZARD_WORK_REPORT_MAX) || "it is over" });
    };
    void brain
      .work({ goal, ...(who ? { for: who } : {}), ...(testing(visit.serverId) ? { testMode: true } : {}) }, skillFor(requestId, visit, turn, controller, who), {
        signal: controller.signal,
        mayContinue: () => spend(visit.serverId),
        ask: askFor(requestId, visit, work, turn),
        say: sayFor(requestId, visit, work, turn),
        onTurn: (t) => {
          const steps = summarizeSteps(t.steps);
          emit({ ...base, stage: "work", detail: `turn ${t.round}${t.plan ? ` plan: ${t.plan}` : ""} | ${t.steps.length} steps: ${steps}` });
        },
      })
      .then((outcome) => {
        emit({ ...base, stage: "work", ms: deps.now() - started, detail: `${outcome.interrupted ? "cut short" : outcome.ok ? "done" : "stopped"} after ${outcome.rounds} turns and ${outcome.skills} steps: ${outcome.report}` });
        if (!outcome.interrupted) return over(outcome.ok, outcome.report);
        if (visit.work !== work) return;
        visit.work = null;
        visit.lastResults = [...visit.lastResults, { type: "work", ok: false, message: `your work (${goal.slice(0, 120)}) was ${outcome.report}: you turned to something else` }].slice(-8);
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        emit({ ...base, stage: "error", detail: `work failed: ${err instanceof Error ? err.message : String(err)}` });
        over(false, "You lost the thread of the work halfway and stopped.");
      });
  }

  function emit(event: Omit<WizardEvent, "at">): void {
    const full: WizardEvent = { ...event, at: new Date(deps.now()).toISOString() };
    // Everything he hears, says and does goes in the log (only the mod's fixed welcome speeches don't pass through here)
    const results = full.results?.length ? ` results=${full.results.map((r) => `${r.ok ? "ok" : "FAIL"}[${r.type}${r.message ? `: ${r.message}` : ""}]`).join(",")}` : "";
    deps.log(
      `[wizard] ${full.stage} server=${full.serverId} viewer=${full.viewer} turn=${full.turn}` +
        `${full.speaker ? ` speaker=${full.speaker}` : ""}${full.question ? ` question: "${full.question}"` : ""}` +
        `${full.message ? ` heard: "${full.message}"` : ""}${full.speech ? ` said: "${full.speech}"` : ""}` +
        `${full.mood ? ` mood=${full.mood}` : ""}${full.sound ? ` sound=${full.sound}` : ""}${full.temper ? ` temper=${full.temper}` : ""}` +
        `${full.actions?.length ? ` actions=${JSON.stringify(full.actions)}` : ""}${results}` +
        `${full.ms !== undefined ? ` ms=${full.ms}` : ""}${full.detail ? ` (${full.detail})` : ""}`,
    );
    if (testing(full.serverId)) {
      const line = debugLine(full);
      if (line) debug(full.serverId, full.requestId, line);
    }
    for (const listener of listeners) {
      try {
        listener(full);
      } catch {
        // A listener is a dev console.
      }
    }
  }

  /** Test mode: one line for the testers' chat (wizard.debug). */
  function debug(serverId: string, requestId: string, text: string): void {
    if (!testing(serverId) || !text.trim()) return;
    deps.bridge.send(serverId, { type: "wizard.debug", request_id: requestId, text: text.replace(/\s+/g, " ").trim().slice(0, WIZARD_DEBUG_MAX) });
  }

  /** Takes one brain call from the server's hourly budget; false when it is used up. */
  function spend(serverId: string): boolean {
    if (testing(serverId)) return true;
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

  function remember(requestId: string, visit: Visit): void {
    for (const [id, old] of asked) if (visit.at - old.at > ASKED_TTL_MS) asked.delete(id);
    for (const [id, old] of visits) if (visit.at - old.at > VISIT_TTL_MS) forget(id);
    asked.set(requestId, visit);
    if (asked.size > MAX_ASKED) {
      const oldest = asked.keys().next().value;
      if (oldest !== undefined) asked.delete(oldest);
    }
  }

  /** The visit is over: he stops talking, and writes down what he wants to remember of it. */
  function forget(requestId: string): void {
    const visit = visits.get(requestId);
    if (!visit) return;
    visit.controller?.abort();
    stopWork(visit);
    visits.delete(requestId);
    void takeNotes(requestId, visit).catch((err) =>
      emit({ serverId: visit.serverId, requestId, viewer: visit.viewer, turn: visit.lastTurn, stage: "error", detail: `notes failed: ${err instanceof Error ? err.message : String(err)}` }),
    );
  }

  /** A player he deals with this visit; undefined without a usable uuid, or past the most he keeps track of. */
  function meet(visit: Visit, name: string, uuid: unknown): VisitPlayer | undefined {
    const known = visit.players.get(name);
    if (known) return known;
    if (typeof uuid !== "string" || !UUID.test(uuid.toLowerCase()) || visit.players.size >= MAX_NOTED_PLAYERS) return undefined;
    const player: VisitPlayer = { uuid: uuid.toLowerCase(), name, note: undefined, recalled: false, dealt: false, attacks: 0, food: 0, slew: 0, spared: 0 };
    visit.players.set(name, player);
    return player;
  }

  /** What he remembers of a player, the first time they come up in a visit; undefined after that, or when it can't be read. */
  async function recall(visit: Visit, player: VisitPlayer): Promise<WizardMemory | undefined> {
    if (!deps.notes || player.recalled) return undefined;
    player.recalled = true;
    try {
      player.note = await deps.notes.read(visit.serverId, player.uuid);
    } catch (err) {
      // Unknown, not "never met": no memory in the prompt, and no note written over the one we couldn't read
      deps.log(`[wizard] could not read notes on ${player.name}: ${err instanceof Error ? err.message : String(err)}`);
      return undefined;
    }
    return { name: player.name, text: memoryText(player.note, deps.now()) };
  }

  /** The mod's latest hit counts: they are totals for the visit, so the newest replaces the older ones. */
  function countHits(visit: Visit, raw: unknown): void {
    for (const hit of hitsOf(raw)) {
      const known = visit.hits.get(hit.uuid);
      if (!known || hit.count > known.count) visit.hits.set(hit.uuid, { name: hit.name, count: hit.count });
    }
  }

  /**
   * After the visit: the brain adds a journal entry on each player he dealt with, and code adds this visit's exact
   * tally (hits, attacks, food) and any name they asked for. Someone who only hit him still gets their hits counted.
   */
  async function takeNotes(requestId: string, visit: Visit): Promise<void> {
    if (!deps.enabled || !deps.notes) return;
    for (const [uuid, hit] of visit.hits) meet(visit, hit.name, uuid);
    const hitsOn = (p: VisitPlayer) => visit.hits.get(p.uuid)?.count ?? 0;
    const worth = (p: VisitPlayer) => p.dealt || p.callName !== undefined || hitsOn(p) > 0 || p.attacks > 0 || p.food > 0 || p.slew > 0 || p.spared > 0;
    const candidates = [...visit.players.values()].filter(worth);
    // Their old note is needed to add to it; one that can't be read is left alone
    for (const player of candidates) if (!player.recalled) await recall(visit, player);
    const players = candidates.filter((p) => p.note !== undefined);
    if (!players.length) return;
    const started = deps.now();
    const writing = players.filter((p) => p.dealt);
    let written: Array<{ name: string; entry: string }> = [];
    if (deps.brain && visit.last && writing.length && spend(visit.serverId)) {
      try {
        written = await deps.brain.remember(question(visit), visit.last, visit.lastResults, writing.map((p) => ({ name: p.name, journal: journalText(p.note?.entries ?? [], deps.now()) })));
      } catch (err) {
        // The tally is still worth keeping without fresh notes
        emit({ serverId: visit.serverId, requestId, viewer: visit.viewer, turn: visit.lastTurn, stage: "error", detail: `notes failed: ${err instanceof Error ? err.message : String(err)}` });
      }
    }
    const byName = new Map(written.map((w) => [w.name.toLowerCase(), w.entry]));
    for (const player of players) {
      const old = player.note;
      await deps.notes.write(
        visit.serverId,
        { uuid: player.uuid, name: player.name },
        {
          entry: byName.get(player.name.toLowerCase()) ?? "",
          meetings: (old?.meetings ?? 0) + 1,
          seenAt: deps.now(),
          callName: player.callName ?? old?.callName ?? null,
          hits: (old?.hits ?? 0) + hitsOn(player),
          attacks: (old?.attacks ?? 0) + player.attacks,
          food: (old?.food ?? 0) + player.food,
          slew: (old?.slew ?? 0) + player.slew,
          spared: (old?.spared ?? 0) + player.spared,
        },
      );
    }
    emit({ serverId: visit.serverId, requestId, viewer: visit.viewer, turn: visit.lastTurn, stage: "remembered", detail: players.map((p) => p.name).join(", "), ms: deps.now() - started });
  }

  /** Names players asked to be called, for the newest line's <world>: this visit's, else from his book. */
  function callNames(visit: Visit): Array<{ name: string; callName: string }> {
    const names: Array<{ name: string; callName: string }> = [];
    for (const p of visit.players.values()) {
      const callName = p.callName ?? p.note?.callName ?? undefined;
      if (callName) names.push({ name: p.name, callName });
    }
    return names;
  }

  function giveUp(requestId: string, visit: Visit, turn: number, why: string): void {
    // Something he only noticed: nobody waits for a line, so he lets it be instead of taking his leave
    if (turn > 0 && visit.exchanges.at(-1)?.heard.kind === "event") {
      emit({ serverId: visit.serverId, requestId, viewer: visit.viewer, turn, stage: "ignored", detail: why });
      return;
    }
    deps.bridge.send(visit.serverId, {
      type: "wizard.perform",
      request_id: requestId,
      ...(turn > 0 ? { turn } : {}),
      text: turn === 0 ? GIVE_UP_LINE : LEAVE_LINE,
      mood: turn === 0 ? "grumpy" : "mysterious",
      actions: [],
      audio: false,
      give_up: true,
    });
    emit({ serverId: visit.serverId, requestId, viewer: visit.viewer, turn, stage: "gave_up", detail: why });
  }

  /** One answer: the brain, wizard.perform, then the voice. Turn 0 answers the question, later turns a chat line. */
  async function answer(requestId: string, visit: Visit, turn: number): Promise<void> {
    const base = { serverId: visit.serverId, requestId, viewer: visit.viewer, turn };
    if (!deps.enabled) return giveUp(requestId, visit, turn, "the Wizard is switched off (WIZARD_ENABLED)");
    if (!deps.brain) return giveUp(requestId, visit, turn, "no ANTHROPIC_API_KEY");
    if (!spend(visit.serverId)) return giveUp(requestId, visit, turn, `hourly limit of ${deps.hourlyLimit} reached`);

    const started = deps.now();
    visit.controller?.abort();
    const controller = new AbortController();
    visit.controller = controller;
    // Who this line is about: whom he visits (turn 0), or who spoke or was noticed. What he remembers of them goes in.
    const heard = turn === 0 ? undefined : visit.exchanges.at(-1)?.heard;
    const visitedName = visit.summonedBy ?? deps.bridge.state(visit.serverId)?.online.get(visit.playerUuid);
    const about = heard ? visit.players.get(heard.speaker) : visitedName ? meet(visit, visitedName, visit.playerUuid) : undefined;
    if (about) {
      const memory = await recall(visit, about);
      if (memory && heard) heard.memory = memory;
      else if (memory) visit.memory = memory;
    }
    // Several spoke at once: what he remembers of each of them goes in too
    for (const other of heard?.others ?? []) {
      const player = visit.players.get(other.speaker);
      const memory = player ? await recall(visit, player) : undefined;
      if (memory) other.memory = memory;
    }
    // His voice can start before the answer is complete: the socket opens now, alongside the brain call, and the
    // speech goes in as it is written. The first word sends wizard.speak, so the mod starts talking right away.
    const session = deps.liveTts ? deps.liveTts.open() : null;
    const cap = speechCap(heard);
    const early: { mood?: WizardMood; sound?: WizardSound; to?: string } = {};
    let spoken = "";
    let voice: Promise<void> | null = null;
    const onSpeech = (text: string) => {
      if (!session || controller.signal.aborted) return;
      let piece = voice ? text : text.trimStart();
      if (!piece) return;
      piece = fit(piece, cap - spoken.length);
      if (!piece) return;
      if (!voice) {
        const to = heard?.others?.length && early.to ? answeredOf(heard, early.to) : undefined;
        const mood = early.mood ?? "dramatic";
        if (!deps.bridge.send(visit.serverId, { type: "wizard.speak", request_id: requestId, turn, mood, ...(early.sound ? { sound: early.sound } : {}), ...(to && /^[A-Za-z0-9_]{1,16}$/.test(to) ? { to } : {}) })) {
          controller.abort();
          return;
        }
        const speaking: Speaking = { turn, text: () => spoken, spokenBy: (ms) => (session.aligned() ? session.spokenBy(ms) : null), firstAudioAt: null, until: null, mood, stop: () => session.abort() };
        visit.speaking = speaking;
        voice = speak(base, wizardStreamId(requestId, turn), session.frames, controller, started, speaking);
        emit({ ...base, stage: "speaking", ms: deps.now() - started, detail: "streamed; first words written" });
      }
      spoken += piece;
      session.push(piece);
    };
    const onField = (key: "to" | "mood" | "sound", value: string | null) => {
      if (key === "mood" && value && (WIZARD_MOODS as readonly string[]).includes(value)) early.mood = value as WizardMood;
      if (key === "sound" && value && (WIZARD_SOUNDS as readonly string[]).includes(value)) early.sound = value as WizardSound;
      if (key === "to" && value) early.to = value;
    };
    let reply: WizardAnswer;
    try {
      reply = await deps.brain.answer(question(visit), lookupFor(requestId, visit, turn, controller), session ? { speech: onSpeech, field: onField, signal: controller.signal } : undefined);
    } catch (err) {
      session?.abort();
      // Interrupted, or a newer turn took over: nothing to say for this one
      if (controller.signal.aborted) return;
      return giveUp(requestId, visit, turn, `brain failed: ${err instanceof Error ? err.message : String(err)}`);
    }
    if (controller.signal.aborted) {
      session?.abort();
      return;
    }
    if (voice) {
      // What he actually said is what went to the voice
      session!.end();
      reply = { ...reply, speech: spoken.trim() };
    } else {
      session?.abort();
    }
    // His temper is toward whoever he answers: a viewer's question is not the streamer's doing. He strikes only when
    // furious at someone he was already angry at, so a warning always comes first. Over something he only noticed he
    // never strikes, except being hit: that is said to his face, and the hitter is fair game (the mod agrees).
    const reacting = heard?.kind === "event";
    const struck = reacting && heard?.event === "struck";
    // Whom he answers: the one speaker, or of several the one he named (only someone who spoke counts)
    const answered = heard ? answeredOf(heard, reply.to) : undefined;
    const whom = answered ?? visit.summonedBy ?? `viewer:${visit.viewer}`;
    const several = (heard?.others?.length ?? 0) > 0;
    const to = several && answered && /^[A-Za-z0-9_]{1,16}$/.test(answered) ? { to: answered } : {};
    const told = answered ? visit.players.get(answered) ?? about : about;
    const before = visit.tempers.get(whom);
    // He climbs one step a line at most (calm, irritated, angry, furious); cooling down may be as quick as he likes.
    // So "furious" always comes after "angry", which was the warning.
    // How a boss fight ended counts too: that is when he cools down; spared, he is calm with them at once
    const spared = reacting && heard?.event === "spared";
    const counts = !reacting || struck || heard?.event === "fight_over" || spared;
    // Being cut off counts like anything said to his face: the brain weighs it (an apology or a good reason calms him)
    const cutOff = visit.last?.interrupted === true && visit.cutBy !== undefined && visit.cutBy.toLowerCase() === whom.toLowerCase();
    // Test mode: he stays calm whatever happens, so he never refuses out of temper and never strikes
    const test = testing(visit.serverId);
    const temper = test || spared ? "calm" : counts || cutOff ? stepped(before, reply.temper) : before ?? "calm";
    const mayStrike = !test && counts && temper === "furious" && (before === "angry" || before === "furious");
    if (counts || cutOff) visit.tempers.set(whom, temper);
    // For the mod to show: toward an in-game player (a name), not a viewer
    const shown = { temper, ...(/^[A-Za-z0-9_]{1,16}$/.test(whom) ? { temper_at: whom } : {}) };
    const fair = fairActions(reply.actions, { ...allowance(visit), mayStrike, ...helpRules(visit, answered), test });
    spendAllowance(visit, fair);
    const actions = fair.actions;
    // The exact tally, kept by code: what he gave and how often he struck, and a name the speaker asked for
    if (told) {
      told.food += fair.food;
      told.attacks += actions.filter((a) => a.type === "attack").length;
      if (reply.callName && heard?.kind !== "event") told.callName = reply.callName;
      if (spared) told.spared++;
    }
    // The conversation keeps what he tried; what fair play refused comes back to him as failed results
    // Work he orders himself to is not for the mod: once the line is out, the brain carries it out with his body
    const mayWork = reply.work !== undefined && !inHollow(visit) && deps.brain.work !== undefined;
    const workRefused: WizardActionResult[] = reply.work && !mayWork ? [{ type: "work", ok: false, message: "refused: not in the Hollow: here you only talk and show off" }] : [];
    visit.last = { speech: reply.speech, mood: reply.mood, ...(reply.sound ? { sound: reply.sound } : {}), temper, actions: reply.actions, ...(reply.work ? { work: reply.work } : {}) };
    visit.lastTurn = turn;
    visit.lastResults = [...fair.refused, ...workRefused];
    const workFor = answered ?? visitedName;
    const sameWork = (a: string, b: string) => a.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim() === b.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
    const beginWork = () => {
      // The very work he is already on, ordered again: it simply goes on (starting over would abandon what stands)
      if (mayWork && reply.work && visit.work && sameWork(visit.work.goal, reply.work)) emit({ ...base, stage: "work", detail: `already on it: ${reply.work}` });
      else if (mayWork && reply.work) startWork(requestId, visit, turn, reply.work, workFor && /^[A-Za-z0-9_]{1,16}$/.test(workFor) ? workFor : undefined);
      else if (visit.work && actions.some((a) => TASK_ACTIONS.has(a.type))) {
        // Something else to do with his legs: the work he was on ends here
        emit({ ...base, stage: "work", detail: `dropped for ${actions.map((a) => a.type).join(", ")}: ${visit.work.goal}` });
        stopWork(visit);
      }
    };
    if (told && (reply.speech || actions.length)) told.dealt = true;
    const refusedEvent = () => {
      if (fair.refused.length) emit({ ...base, stage: "results", results: fair.refused, detail: "fair play" });
    };
    // What he heard was not for him (players talking to each other, or to their stream): he keeps quiet and listens on
    if (!reply.speech && heard && !reacting) {
      deps.bridge.send(visit.serverId, { type: "wizard.act", request_id: requestId, turn, actions: [], overheard: true, ...(counts && temper !== before ? shown : {}) });
      emit({ ...base, stage: "overheard", temper, ms: deps.now() - started });
      return;
    }
    // A reaction to something he noticed may be silence, or actions without a word
    if (!reply.speech) {
      if (actions.length || (counts && temper !== before)) deps.bridge.send(visit.serverId, { type: "wizard.act", request_id: requestId, turn, actions, ...shown });
      emit({ ...base, stage: actions.length ? "answered" : "ignored", actions, temper, ms: deps.now() - started });
      refusedEvent();
      beginWork();
      return;
    }

    const audio = voice !== null || deps.tts !== null;
    const sent = deps.bridge.send(visit.serverId, {
      type: "wizard.perform",
      request_id: requestId,
      ...(turn > 0 ? { turn } : {}),
      text: reply.speech,
      mood: reply.mood,
      ...(reply.sound ? { sound: reply.sound } : {}),
      actions,
      ...shown,
      ...to,
      audio,
      ...(voice ? { streamed: true } : {}),
    });
    emit({ ...base, stage: sent ? "answered" : "error", speech: reply.speech, actions, mood: reply.mood, ...(reply.sound ? { sound: reply.sound } : {}), temper, ms: deps.now() - started, ...(reply.refused ? { detail: "declined; deflected" } : sent ? {} : { detail: "the server is gone" }) });
    refusedEvent();
    if (sent) beginWork();
    if (voice) {
      await voice;
      return;
    }
    if (!sent || !deps.tts) return;
    const speech = reply.speech;
    const speaking: Speaking = { turn, text: () => speech, spokenBy: () => null, firstAudioAt: null, until: null, mood: reply.mood, stop: () => controller.abort() };
    visit.speaking = speaking;
    await speak(base, wizardStreamId(requestId, turn), deps.tts(speech, controller.signal), controller, started, speaking);
  }

  /** Streams his voice; an aborted or failed stream ends with aborted=true so the mod mimes the rest. */
  async function speak(base: Omit<WizardEvent, "at" | "stage">, streamId: string, frames: AsyncIterable<Int16Array>, controller: AbortController, started: number, speaking?: Speaking): Promise<void> {
    let seq = 0;
    let samples = 0;
    try {
      for await (const piece of frames) {
        if (controller.signal.aborted) break;
        if (!deps.bridge.send(base.serverId, { type: "audio.chunk", stream_id: streamId, seq, pcm: pcmBase64(piece) })) {
          controller.abort();
          break;
        }
        if (seq === 0) {
          if (speaking) speaking.firstAudioAt = deps.now();
          emit({ ...base, stage: "speaking", ms: deps.now() - started, detail: "first audio" });
        }
        seq++;
        samples += piece.length;
      }
    } catch (err) {
      if (speaking) speaking.until = deps.now();
      if (!controller.signal.aborted) {
        deps.bridge.send(base.serverId, { type: "audio.end", stream_id: streamId, samples, aborted: true });
        emit({ ...base, stage: "error", detail: `voice failed: ${err instanceof Error ? err.message : String(err)}` });
        return;
      }
    }
    const aborted = controller.signal.aborted;
    // Still talking in the game until what was sent has played (and a little more for the mod's buffer)
    if (speaking) speaking.until = (speaking.firstAudioAt ?? deps.now()) + Math.round((samples / 48_000) * 1000) + 500;
    deps.bridge.send(base.serverId, { type: "audio.end", stream_id: streamId, samples, ...(aborted ? { aborted: true } : {}) });
    emit({ ...base, stage: "spoken", detail: `${(samples / 48_000).toFixed(1)} s${aborted ? ", cut off" : ""}` });
  }

  /** What the brain gets: the question, who is around, and the conversation so far. */
  function question(visit: Visit) {
    const state = deps.bridge.state(visit.serverId);
    const streamer = state?.online.get(visit.playerUuid);
    const online = state ? [...state.online.values()].slice(0, 50) : [];
    return {
      question: visit.question,
      viewer: visit.viewer,
      exchanges: visit.exchanges,
      online,
      ...(streamer ? { streamer } : {}),
      ...(visit.summonedBy ? { summonedBy: visit.summonedBy, context: visit.arrivedContext } : {}),
      ...(visit.occasion ? { occasion: visit.occasion } : {}),
      ...(visit.redeemer ? { redeemer: visit.redeemer } : {}),
      ...(visit.memory ? { memory: visit.memory } : {}),
      ...(visit.carried.length ? { memories: visit.carried } : {}),
      ...(testing(visit.serverId) ? { testMode: true } : {}),
    };
  }

  /** Whom guard and blast help by default this line, and whom he won't help at all (angry or furious with them). */
  function helpRules(visit: Visit, speaker: string | undefined): { requester?: string; angryAt: Set<string>; inHollow: boolean } {
    const angryAt = new Set<string>();
    for (const [name, temper] of visit.tempers) if (temper === "angry" || temper === "furious") angryAt.add(name.toLowerCase());
    const requester = speaker ?? visit.summonedBy ?? deps.bridge.state(visit.serverId)?.online.get(visit.playerUuid);
    return { ...(requester ? { requester: requester.toLowerCase() } : {}), angryAt, inHollow: inHollow(visit) };
  }

  /** He came to someone in a rift (the Hollow): there he only talks and shows off. */
  function inHollow(visit: Visit): boolean {
    return visit.occasion === "rift_welcome" || HOLLOW_WHERE.test(visit.arrivedContext?.player?.where ?? "");
  }

  /** Some of a turn's actions failed: the brain gets one try to fix them. */
  async function repair(requestId: string, visit: Visit, turn: number, results: WizardActionResult[]): Promise<void> {
    const base = { serverId: visit.serverId, requestId, viewer: visit.viewer, turn };
    if (!deps.enabled || !deps.brain || !visit.last || visit.repaired.has(turn)) return;
    visit.repaired.add(turn);
    if (!spend(visit.serverId)) return;
    const started = deps.now();
    let actions: WizardAction[];
    try {
      actions = await deps.brain.repair(question(visit), visit.last, results);
    } catch (err) {
      emit({ ...base, stage: "error", detail: `repair failed: ${err instanceof Error ? err.message : String(err)}` });
      return;
    }
    // A newer turn started meanwhile: too late for this one.
    if (!visits.has(requestId) || visit.lastTurn !== turn) return;
    const fair = fairActions(actions, { ...allowance(visit), mayStrike: false, ...helpRules(visit, visit.exchanges.at(-1)?.heard.speaker), test: testing(visit.serverId) });
    spendAllowance(visit, fair);
    actions = fair.actions;
    if (!actions.length) return;
    deps.bridge.send(visit.serverId, { type: "wizard.act", request_id: requestId, turn, actions });
    emit({ ...base, stage: "repaired", actions, ms: deps.now() - started });
  }

  function run(requestId: string, visit: Visit, turn: number): void {
    void answer(requestId, visit, turn).catch((err) =>
      emit({ serverId: visit.serverId, requestId, viewer: visit.viewer, turn, stage: "error", detail: err instanceof Error ? err.message : String(err) }),
    );
  }

  deps.bridge.tap((event) => {
    if (event.kind === "out") {
      const msg: ActionTrigger = event.message;
      if (msg.action !== "wizard.ask" || !msg.request_id) return;
      const visit: Visit = {
        serverId: event.serverId,
        question: msg.metadata?.question ?? "",
        viewer: msg.viewer_name ?? "a viewer",
        playerUuid: msg.player_uuid.toLowerCase(),
        at: deps.now(),
        ...freshVisit(),
      };
      remember(msg.request_id, visit);
      emit({ serverId: visit.serverId, requestId: msg.request_id, viewer: visit.viewer, turn: 0, stage: "asked", question: visit.question });
      return;
    }
    if (event.kind === "disconnect") {
      for (const pending of [...lookups.values()]) if (pending.serverId === event.serverId) pending.finish(false, "the server is gone");
      for (const pending of [...skillWaits.values()]) if (pending.serverId === event.serverId) pending.finish(false, "the server is gone", true);
      for (const [id, visit] of visits) if (visit.serverId === event.serverId) forget(id);
      for (const [id, visit] of asked) if (visit.serverId === event.serverId) asked.delete(id);
      // The mod says it again after its next hello
      testServers.delete(event.serverId);
      return;
    }
    if (event.kind !== "in") return;
    if (!event.raw.includes('"action.result"') && !event.raw.includes('"wizard.')) return;
    // (wizard.arrive, .chat, .result, .done: all below)
    let msg: {
      type?: unknown;
      request_id?: unknown;
      status?: unknown;
      player?: { name?: unknown; uuid?: unknown };
      data?: {
        request_id?: unknown;
        turn?: unknown;
        message?: unknown;
        detail?: unknown;
        kind?: unknown;
        repair?: unknown;
        results?: unknown;
        nearby?: unknown;
        task?: unknown;
        hostiles?: unknown;
        player?: unknown;
        hits?: unknown;
        reason?: unknown;
        killer?: unknown;
        call_id?: unknown;
        occasion?: unknown;
        redeemer?: unknown;
        scripted?: unknown;
        said?: unknown;
        ok?: unknown;
        result?: unknown;
        played_ms?: unknown;
        by?: unknown;
        voice?: unknown;
        looking?: unknown;
        lines?: unknown;
        interrupted?: unknown;
      };
    };
    try {
      msg = JSON.parse(event.raw);
    } catch {
      return;
    }
    // Test mode switched in the game (also sent after every hello)
    if (msg.type === "wizard.mode") {
      const on = (msg as { test_mode?: unknown }).test_mode === true;
      if (on !== testServers.has(event.serverId)) deps.log(`[wizard] test mode ${on ? "ON" : "off"} server=${event.serverId}`);
      if (on) testServers.add(event.serverId);
      else testServers.delete(event.serverId);
      return;
    }
    // How far he got before he was cut off
    if (msg.type === "wizard.interrupted") {
      const turn = msg.data?.turn;
      const played = msg.data?.played_ms;
      if (typeof msg.data?.request_id !== "string" || typeof turn !== "number") return;
      const waiting = cutWaits.get(`${msg.data.request_id}:${turn}`);
      if (waiting) waiting(typeof played === "number" && played >= 0 ? played : null);
      // Cut off in the game (a hit): the same as being talked over, minus telling the mod
      else if (typeof msg.data.reason === "string") {
        interrupt(event.serverId, msg.data.request_id, typeof msg.data.by === "string" ? msg.data.by.slice(0, 32) : "someone", {
          playedMs: typeof played === "number" && played >= 0 ? played : 0,
          reason: msg.data.reason.slice(0, 32),
        });
      }
      return;
    }
    // The mod's answer to one of his lookups
    if (msg.type === "wizard.lookup_result") {
      const pending = typeof msg.data?.call_id === "string" ? lookups.get(msg.data.call_id) : undefined;
      if (!pending || pending.serverId !== event.serverId || pending.requestId !== msg.data?.request_id) return;
      const text = typeof msg.data?.result === "string" ? msg.data.result.slice(0, 2_000) : "";
      pending.finish(msg.data?.ok === true && text.length > 0, text || "the world gave no answer");
      return;
    }
    // How one skill of his body went
    if (msg.type === "wizard.skill_result") {
      const pending = typeof msg.data?.call_id === "string" ? skillWaits.get(msg.data.call_id) : undefined;
      if (!pending || pending.serverId !== event.serverId || pending.requestId !== msg.data?.request_id) return;
      const text = typeof msg.data?.result === "string" ? msg.data.result.slice(0, 6_000) : "";
      pending.finish(msg.data?.ok === true, text || "his body gave no answer", msg.data?.interrupted === true);
      return;
    }
    if (msg.type === "action.result" && typeof msg.request_id === "string") {
      const visit = asked.get(msg.request_id);
      if (!visit || visit.serverId !== event.serverId) return;
      asked.delete(msg.request_id);
      // Not ok: he never appeared (busy, safe zone, ...); redemptions.ts refunds it.
      if (msg.status !== "ok") return;
      visits.set(msg.request_id, visit);
      run(msg.request_id, visit, 0);
      return;
    }
    const requestId = typeof msg.data?.request_id === "string" ? msg.data.request_id : null;
    if (!requestId) return;
    // Summoned with the in-game command: a visit with no viewer and no question; he greets whom he came to.
    if (msg.type === "wizard.arrive") {
      if (visits.has(requestId) || typeof msg.player?.name !== "string") return;
      const player = msg.player as { name: string; uuid?: unknown };
      const occasion = occasionOf(msg.data?.occasion);
      const redeemer = typeof msg.data?.redeemer === "string" ? msg.data.redeemer.trim().slice(0, 64) : "";
      const visit: Visit = {
        serverId: event.serverId,
        question: "",
        summonedBy: player.name,
        arrivedContext: contextOf(msg.data),
        ...(occasion ? { occasion } : {}),
        ...(redeemer ? { redeemer } : {}),
        viewer: player.name,
        playerUuid: typeof player.uuid === "string" ? player.uuid.toLowerCase() : "",
        at: deps.now(),
        ...freshVisit(),
      };
      visits.set(requestId, visit);
      countHits(visit, msg.data?.hits);
      // A welcome whose speech the mod says itself: that speech is his first line, and he answers from turn 1 on
      const said = msg.data?.scripted === true && typeof msg.data?.said === "string" ? msg.data.said.trim().slice(0, 3000) : "";
      if (said) {
        visit.last = { speech: said, mood: "dramatic", temper: "calm", actions: [] };
        visit.lastTurn = 0;
        // He dealt with them (his journal gets an entry on this meeting, even if they ask nothing)
        const met = meet(visit, player.name, player.uuid);
        if (met) met.dealt = true;
        emit({ serverId: visit.serverId, requestId, viewer: visit.viewer, turn: 0, stage: "asked", question: `(welcome: ${visit.occasion ?? "scripted"}, speech by the mod)` });
        return;
      }
      emit({ serverId: visit.serverId, requestId, viewer: visit.viewer, turn: 0, stage: "asked", question: visit.occasion === "crater_repair" ? `(crater repair: rocket by ${visit.redeemer ?? "a viewer"})` : visit.occasion && visit.occasion !== "summon" ? `(welcome: ${visit.occasion})` : "(summoned in game)" });
      run(requestId, visit, 0);
      return;
    }
    const visit = visits.get(requestId);
    if (!visit || visit.serverId !== event.serverId) return;
    // Someone near him said something, or he noticed something happen: he replies (or, for an event, may not).
    if (msg.type === "wizard.chat" || msg.type === "wizard.observe") {
      const observed = msg.type === "wizard.observe";
      const turn = msg.data?.turn;
      const message = observed ? msg.data?.detail : msg.data?.message;
      if (typeof turn !== "number" || !Number.isInteger(turn) || turn < 1 || typeof message !== "string" || !message.trim() || !visit.last) return;
      const speaker = typeof msg.player?.name === "string" ? msg.player.name : "someone";
      meet(visit, speaker, msg.player?.uuid);
      countHits(visit, msg.data?.hits);
      const context = contextOf(msg.data);
      const names = callNames(visit);
      if (context && names.length) context.callNames = names;
      // The work he is on: so he does not order it again when someone merely talks to him
      if (context && visit.work) context.work = visit.work.goal;
      const asking = visit.work?.asking;
      // He noticed his work's question (he is about to ask it): what that player says from now on is the answer
      if (observed && asking && msg.data?.kind === "work_ask") asking.posed = true;
      // Several lines since his last one: the first is `message` from `player`, the rest come along
      const lines = observed ? [] : linesOf(msg.data?.lines);
      const others: WizardHeardLine[] = lines.slice(1).map((line) => {
        meet(visit, line.name, line.uuid);
        return { speaker: line.name, message: line.message, ...(line.voice ? { aloud: true } : {}), ...(line.looking !== undefined ? { looking: line.looking } : {}) };
      });
      const how = observed
        ? { kind: "event" as const, ...(typeof msg.data?.kind === "string" ? { event: msg.data.kind.slice(0, 32) } : {}) }
        : { ...(msg.data?.voice === true ? { aloud: true } : {}), ...(typeof msg.data?.looking === "boolean" ? { looking: msg.data.looking } : {}), ...(others.length ? { others } : {}) };
      // He had not answered the line before this one yet (more was said while he thought): this one replaces it
      const prev = visit.exchanges.at(-1);
      if (!observed && prev && prev.turn !== undefined && prev.turn > visit.lastTurn && prev.heard.kind !== "event") visit.exchanges.pop();
      visit.exchanges.push({
        turn,
        said: visit.last,
        ...(visit.lastResults.length ? { results: visit.lastResults } : {}),
        heard: { speaker, message: message.slice(0, 256), ...how, context },
      });
      // Long visits: keep the conversation to the last 30 exchanges. What he remembered of a speaker on a line that
      // drops out moves to the first message, so he doesn't forget them halfway through.
      if (visit.exchanges.length > 30) {
        for (const dropped of visit.exchanges.splice(0, visit.exchanges.length - 30)) {
          if (dropped.heard.memory) visit.carried.push(dropped.heard.memory);
        }
      }
      // The answer to the question his work asked: it goes to the work, and he only acknowledges it
      if (!observed && asking?.posed) {
        const heardLines = [{ speaker, message }, ...others];
        const reply = asking.player ? heardLines.find((l) => l.speaker.toLowerCase() === asking.player!.toLowerCase()) : heardLines[0];
        if (reply) {
          if (context) context.answering = asking.question;
          asking.answer(`${reply.speaker} answered: "${reply.message.replace(/[<>"]/g, "").slice(0, 256)}"`);
        }
      }
      const said = others.length ? [`${speaker}: ${message}`, ...others.map((o) => `${o.speaker}: ${o.message}`)].join(" / ") : message;
      emit({ serverId: visit.serverId, requestId, viewer: visit.viewer, turn, stage: observed ? "noticed" : "heard", speaker, message: said, ...(msg.data?.voice === true || others.some((o) => o.aloud) ? { detail: "aloud" } : {}) });
      run(requestId, visit, turn);
      return;
    }
    // How a turn's actions went: remember it, and repair failures once.
    if (msg.type === "wizard.result") {
      const turn = msg.data?.turn;
      const results = resultsOf(msg.data?.results);
      if (typeof turn !== "number" || turn !== visit.lastTurn || !results.length) return;
      visit.lastResults = [...visit.lastResults, ...results].slice(-8);
      emit({ serverId: visit.serverId, requestId, viewer: visit.viewer, turn, stage: "results", results });
      // Only what can be fixed (a command's syntax, a wrong name): a refusal by the rules stays refused
      const failed = results.filter((r) => !r.ok && !/^(refused|nothing to do)\b/i.test(r.message ?? ""));
      if (msg.data?.repair !== true && failed.length) void repair(requestId, visit, turn, failed).catch(() => {});
      return;
    }
    // The visit is over (he left, the player logged off, the server stops): stop talking.
    if (msg.type === "wizard.done") {
      countHits(visit, msg.data?.hits);
      // Slain by a player: they go in his book for it
      const killer = msg.data?.killer as { uuid?: unknown; name?: unknown } | undefined;
      if (msg.data?.reason === "slain" && typeof killer?.name === "string") {
        const slayer = meet(visit, killer.name.slice(0, 32), killer.uuid);
        if (slayer) slayer.slew++;
      }
      forget(requestId);
    }
  });

  return {
    listen(listener: (event: WizardEvent) => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    interrupt,
    /** What he is saying right now, if anything (hearing.ts tells his own echo from real interruptions). */
    speakingLine(serverId: string, requestId: string): string | null {
      const visit = visits.get(requestId);
      const live = visit && visit.serverId === serverId ? talkingNow(visit) : null;
      return live ? live.text() : null;
    },
    /** Something his ears did (hearing.ts), into the same feed and log. */
    report(event: { serverId: string; requestId: string; stage: "heard_voice" | "voice_dropped"; speaker: string; message?: string; ms?: number; detail?: string }): void {
      const visit = visits.get(event.requestId);
      emit({ ...event, viewer: visit?.viewer ?? "-", turn: visit?.lastTurn ?? 0 });
    },
    /** Whether he can answer at all (for the dev console's status line). */
    status(): { enabled: boolean; brain: boolean; voice: boolean; ears: boolean; hourlyLimit: number } {
      return { enabled: deps.enabled, brain: deps.brain !== null, voice: deps.tts !== null, ears: deps.hears === true, hourlyLimit: deps.hourlyLimit };
    },
  };
}

export type WizardDirector = ReturnType<typeof createWizardDirector>;
