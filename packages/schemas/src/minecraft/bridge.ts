import { z } from "zod";
import { actionTriggerSchema } from "./actions";
import { COEN_MAX_TURNS, coenActionSchema, coenGestureSchema, coenSessionSchema } from "./coen";
import { minecraftPlayerEventSchemas, minecraftPlayerSchema } from "./events";
import { guidSchema } from "../ids";
import { VILLAGER_MAX_PLAYERS, VILLAGER_MAX_TEXT, VILLAGER_MAX_VILLAGES, villageIdSchema } from "./villager";
import { WIZARD_LOOKUP_TOOLS, WIZARD_MAX_TURNS, WIZARD_SKILLS, WIZARD_WORK_QUESTION_MAX, WIZARD_WORK_REPORT_MAX, wizardActionsSchema, wizardLookupArgsSchemas, wizardMoodSchema, wizardSkillArgsSchemas, wizardSoundSchema, wizardTemperSchema } from "./wizard";

// The WebSocket protocol between ws-server (role=minecraft) and the
// StreamWizard Minecraft mod (net/Protocol.java, net/Bridge.java). One JSON
// object per text frame, both ways.
//
// Outgoing (BackendToMod) is strict and validated before every send.
// Incoming (ModToBackend) strips unknown keys, and a frame with a type we
// don't know is skipped, never an error: the mod gains events over time.

export const MINECRAFT_PROTOCOL_VERSION = 1;

/** Optional on our messages; if present the mod requires it to be 1. */
const outgoingVersion = z.literal(MINECRAFT_PROTOCOL_VERSION).optional();
const requestId = z.string().min(1).max(128);

/** The mod's Instant.toString(): UTC, 0 to 9 fraction digits. */
const timestamp = z.iso.datetime();

/** Every message from the mod has these. */
const incoming = { v: z.literal(MINECRAFT_PROTOCOL_VERSION), timestamp };

// ── Backend → mod ────────────────────────────────────────────────────────────

/** The mod answers with pong and the same request_id. */
export const pingSchema = z.strictObject({
  type: z.literal("ping"),
  v: outgoingVersion,
  request_id: requestId.optional(),
});
export type MinecraftPing = z.infer<typeof pingSchema>;

/**
 * The Wizard's answer to a wizard.ask (request_id is that trigger's). The mod
 * prints `text` in chat, plays the audio stream with the same id if `audio`,
 * then casts `spell`.
 */
export const wizardPerformSchema = z.strictObject({
  type: z.literal("wizard.perform"),
  v: outgoingVersion,
  request_id: requestId,
  text: z.string().min(1).max(400),
  mood: wizardMoodSchema,
  /** A sound effect played at him as he speaks the line, if any. */
  sound: wizardSoundSchema.optional(),
  /** What he does after the line, in order. */
  actions: wizardActionsSchema,
  /** His temper toward `temper_at` after this line, for the mod to show (aura, action bar); missing: unchanged. */
  temper: wizardTemperSchema.optional(),
  /** The in-game player his temper is toward; missing for a viewer's question. */
  temper_at: z.string().regex(/^[A-Za-z0-9_]{1,16}$/).optional(),
  /** Whom he speaks to, when several people talked: he turns to them, and his actions aim at them. */
  to: z.string().regex(/^[A-Za-z0-9_]{1,16}$/).optional(),
  /**
   * 0 (or missing): the answer to the viewer's question. 1 and up: his reply to the matching wizard.chat, while
   * he stays to talk.
   */
  turn: z.number().int().min(0).max(WIZARD_MAX_TURNS).optional(),
  /** An audio stream follows, with stream_id = wizardStreamId(request_id, turn). */
  audio: z.boolean(),
  /**
   * There is no answer (the brain failed, is off, or the hourly cap is hit): he says `text`, casts nothing, and
   * the visit ends as not completed, so the redeem is refunded.
   */
  give_up: z.boolean().optional(),
  /** A wizard.speak for this turn came first: he is already talking; this brings the text and what he does after. */
  streamed: z.boolean().optional(),
});
export type WizardPerform = z.infer<typeof wizardPerformSchema>;

/**
 * He starts talking before his answer is complete (it streams): the voice follows on stream
 * wizardStreamId(request_id, turn), and wizard.perform for the same turn brings the text and actions later.
 */
export const wizardSpeakSchema = z.strictObject({
  type: z.literal("wizard.speak"),
  v: outgoingVersion,
  request_id: requestId,
  turn: z.number().int().min(0).max(WIZARD_MAX_TURNS),
  mood: wizardMoodSchema.optional(),
  sound: wizardSoundSchema.optional(),
  to: z.string().regex(/^[A-Za-z0-9_]{1,16}$/).optional(),
});
export type WizardSpeak = z.infer<typeof wizardSpeakSchema>;

/** Someone talked over him: he stops talking now (the mod answers with wizard.interrupted: how far he got). */
export const wizardInterruptSchema = z.strictObject({
  type: z.literal("wizard.interrupt"),
  v: outgoingVersion,
  request_id: requestId,
  turn: z.number().int().min(0).max(WIZARD_MAX_TURNS),
  /** The player who interrupted him; he turns to them. */
  by: z.string().regex(/^[A-Za-z0-9_]{1,16}$/).optional(),
});
export type WizardInterrupt = z.infer<typeof wizardInterruptSchema>;

/** Fixed actions for a turn whose commands failed (one repair per turn): no line, he just does it. */
export const wizardActSchema = z.strictObject({
  type: z.literal("wizard.act"),
  v: outgoingVersion,
  request_id: requestId,
  turn: z.number().int().min(0).max(WIZARD_MAX_TURNS),
  /** May be empty when it only carries his temper (a silent reaction to being hit). */
  actions: wizardActionsSchema,
  temper: wizardTemperSchema.optional(),
  temper_at: z.string().regex(/^[A-Za-z0-9_]{1,16}$/).optional(),
  /**
   * The answer to a wizard.chat turn when what he heard was not meant for him (players talking to each other or to
   * their stream): he says nothing and goes back to listening.
   */
  overheard: z.boolean().optional(),
});
export type WizardAct = z.infer<typeof wizardActSchema>;

/**
 * One piece of a speech stream: 48 kHz mono s16le PCM, base64, a whole number
 * of 20 ms frames (960 samples). `seq` counts from 0.
 */
export const audioChunkSchema = z.strictObject({
  type: z.literal("audio.chunk"),
  v: outgoingVersion,
  stream_id: requestId,
  seq: z.number().int().min(0).max(100_000),
  pcm: z.string().min(1).max(262_144).regex(/^[A-Za-z0-9+/]+={0,2}$/),
});
export type AudioChunk = z.infer<typeof audioChunkSchema>;

/** The stream is complete (`samples` in total), or `aborted` when it failed half way. */
export const audioEndSchema = z.strictObject({
  type: z.literal("audio.end"),
  v: outgoingVersion,
  stream_id: requestId,
  samples: z.number().int().min(0).max(48_000 * 120),
  aborted: z.boolean().optional(),
});
export type AudioEnd = z.infer<typeof audioEndSchema>;

/**
 * A lookup he makes while he thinks (a Claude tool call): the mod answers with wizard.lookup_result carrying the
 * same call_id. `args` must fit the tool (wizardLookupArgsSchemas).
 */
export const wizardLookupSchema = z
  .strictObject({
    type: z.literal("wizard.lookup"),
    v: outgoingVersion,
    request_id: requestId,
    turn: z.number().int().min(0).max(WIZARD_MAX_TURNS),
    call_id: z.string().min(1).max(64),
    tool: z.enum(WIZARD_LOOKUP_TOOLS),
    args: z.record(z.string().max(32), z.union([z.string().max(64), z.number()])),
  })
  .refine((m) => wizardLookupArgsSchemas[m.tool].safeParse(m.args).success, { message: "args do not fit the tool", path: ["args"] });
export type WizardLookup = z.infer<typeof wizardLookupSchema>;

/**
 * One skill of his body while he works (a Claude tool call in brain.ts work()): the mod runs it (it may take a
 * minute: walking, digging) and answers with wizard.skill_result carrying the same call_id. `args` must fit the
 * skill (wizardSkillArgsSchemas). `lent_only`: a give of something fair play does not let him hand out; the mod then
 * gives at most what that player handed him earlier.
 */
export const wizardSkillSchema = z
  .strictObject({
    type: z.literal("wizard.skill"),
    v: outgoingVersion,
    request_id: requestId,
    call_id: z.string().min(1).max(64),
    skill: z.enum(WIZARD_SKILLS),
    args: z.record(z.string().max(32), z.union([z.string().max(64), z.number()])),
    /** The player the work is for (who asked for it): where he may dig and build is checked with them. Default: the one he visits. */
    for_player: z.string().regex(/^[A-Za-z0-9_]{1,16}$/).optional(),
    lent_only: z.boolean().optional(),
  })
  .refine((m) => wizardSkillArgsSchemas[m.skill].safeParse(m.args).success, { message: "args do not fit the skill", path: ["args"] });
export type WizardSkillCall = z.infer<typeof wizardSkillSchema>;

/**
 * The work he set himself to is over (done, given up, or out of steps): the mod lets him notice it (wizard.observe,
 * kind work_done) so he can say how it went.
 */
export const wizardWorkDoneSchema = z.strictObject({
  type: z.literal("wizard.work_done"),
  v: outgoingVersion,
  request_id: requestId,
  ok: z.boolean(),
  report: z.string().min(1).max(WIZARD_WORK_REPORT_MAX),
});
export type WizardWorkDone = z.infer<typeof wizardWorkDoneSchema>;

/**
 * His work needs an answer before it goes on (may he use what is in a chest, does the ore go to their pockets or a
 * chest): the mod lets him notice it (wizard.observe, kind work_ask, about `player`) so he asks it in his own words.
 * The next thing that player says is the answer (ws-server hands it to the work).
 */
export const wizardWorkAskSchema = z.strictObject({
  type: z.literal("wizard.work_ask"),
  v: outgoingVersion,
  request_id: requestId,
  question: z.string().min(1).max(WIZARD_WORK_QUESTION_MAX),
  player: z.string().regex(/^[A-Za-z0-9_]{1,16}$/).optional(),
});
export type WizardWorkAsk = z.infer<typeof wizardWorkAskSchema>;

/**
 * A few words he says aloud while he works, about what he is doing ("let me look for some cows"): the mod shows it in
 * chat and plays the voice stream `stream_id` (sent before this, complete) from him. Dropped when he is talking anyway.
 */
export const WIZARD_WORK_SAY_MAX = 120;
export const wizardWorkSaySchema = z.strictObject({
  type: z.literal("wizard.work_say"),
  v: outgoingVersion,
  request_id: requestId,
  text: z.string().min(1).max(WIZARD_WORK_SAY_MAX),
  stream_id: requestId.optional(),
});
export type WizardWorkSay = z.infer<typeof wizardWorkSaySchema>;

/** Test mode only: one line of what he decided or plans (a work turn's plan, a failed step), for the testers' chat. */
export const WIZARD_DEBUG_MAX = 600;
export const wizardDebugSchema = z.strictObject({
  type: z.literal("wizard.debug"),
  v: outgoingVersion,
  request_id: requestId,
  text: z.string().min(1).max(WIZARD_DEBUG_MAX),
});
export type WizardDebug = z.infer<typeof wizardDebugSchema>;

/**
 * What a player said into their microphone (wizard.hear), transcribed: the mod treats it as a line said to him, like
 * chat. Not sent when the utterance was empty, noise or not words.
 */
export const wizardHeardSchema = z.strictObject({
  type: z.literal("wizard.heard"),
  v: outgoingVersion,
  request_id: requestId,
  player_uuid: z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/),
  utterance: z.number().int().min(0),
  text: z.string().min(1).max(256),
  looking: z.boolean().optional(),
});
export type WizardHeard = z.infer<typeof wizardHeardSchema>;

const coenTurn = z.number().int().min(0).max(COEN_MAX_TURNS);
const coenTo = z.string().regex(/^[A-Za-z0-9_]{1,16}$/);

/**
 * AI Coen starts a line while it is still being written: the mod starts his voice (stream
 * coenStreamId(session, turn)) and coen.perform for the same turn brings the text and what he does after.
 */
export const coenSpeakSchema = z.strictObject({
  type: z.literal("coen.speak"),
  v: outgoingVersion,
  session: coenSessionSchema,
  turn: coenTurn,
  /** The player he says it to (he turns to them). */
  to: coenTo.optional(),
  gesture: coenGestureSchema.optional(),
});
export type CoenSpeak = z.infer<typeof coenSpeakSchema>;

/** One line of AI Coen: turn 0 is his greeting (coen.meet), 1 and up his answer to the matching coen.chat. */
export const coenPerformSchema = z.strictObject({
  type: z.literal("coen.perform"),
  v: outgoingVersion,
  session: coenSessionSchema,
  turn: coenTurn,
  /** What he says (shown in chat too); empty when he has nothing to say. */
  text: z.string().max(400),
  to: coenTo.optional(),
  gesture: coenGestureSchema.optional(),
  action: coenActionSchema,
  /** His voice follows (or already started) as audio.chunk frames. */
  audio: z.boolean(),
  /** A coen.speak for this turn came first: he is already talking. */
  streamed: z.boolean().optional(),
  /** The brain can't answer (off, over its budget, failed): the mod ends the talk with a stock line. */
  give_up: z.boolean().optional(),
});
export type CoenPerform = z.infer<typeof coenPerformSchema>;

/** What a player said into their microphone near him (coen.hear), as text. */
export const coenHeardSchema = z.strictObject({
  type: z.literal("coen.heard"),
  v: outgoingVersion,
  session: coenSessionSchema,
  player_uuid: z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/),
  utterance: z.number().int().min(0),
  text: z.string().min(1).max(256),
});
export type CoenHeard = z.infer<typeof coenHeardSchema>;

/**
 * A villager in `village` says a line from a streamer's Twitch chat: the mod picks one near the players there, shows
 * `chatter: text` over its head and plays the audio stream `stream_id` (villagerStreamId) from it. The mod answers
 * villager.done with the same stream_id.
 */
export const villagerSaySchema = z.strictObject({
  type: z.literal("villager.say"),
  v: outgoingVersion,
  village: villageIdSchema,
  stream_id: requestId,
  /** The chatter's display name. */
  chatter: z.string().min(1).max(64),
  text: z.string().min(1).max(VILLAGER_MAX_TEXT),
  /** An audio stream follows; false: show the line only (no voice). */
  audio: z.boolean(),
});
export type VillagerSay = z.infer<typeof villagerSaySchema>;

/** Lines of a streamer's chat shown at once in their rift's sky (rift.chat). */
export const RIFT_CHAT_MAX_LINES = 8;

/**
 * A line of a streamer's Twitch chat for the sky of their rift, sent while they are in it: the mod shows
 * `chatter: text` on a floating board above their island (newest at the bottom) and fades it out after a while.
 */
export const riftChatSchema = z.strictObject({
  type: z.literal("rift.chat"),
  v: outgoingVersion,
  /** The rift owner (the streamer whose chat it is). */
  player_uuid: z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/),
  /** Twitch message id, for rift.chat_remove. */
  message_id: z.string().min(1).max(128),
  chatter_id: z.string().min(1).max(64),
  /** The chatter's display name. */
  chatter: z.string().min(1).max(64),
  /** The chatter's Twitch name colour, "#rrggbb"; absent when they never picked one. */
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
  text: z.string().min(1).max(VILLAGER_MAX_TEXT),
});
export type RiftChat = z.infer<typeof riftChatSchema>;

/**
 * Moderation took chat away: drop the line `message_id`, or every line of `chatter_id`, or (neither) all lines from
 * the sky of `player_uuid`'s rift.
 */
export const riftChatRemoveSchema = z.strictObject({
  type: z.literal("rift.chat_remove"),
  v: outgoingVersion,
  player_uuid: z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/),
  message_id: z.string().min(1).max(128).optional(),
  chatter_id: z.string().min(1).max(64).optional(),
});
export type RiftChatRemove = z.infer<typeof riftChatRemoveSchema>;

export const backendToModSchema = z.discriminatedUnion("type", [villagerSaySchema, riftChatSchema, riftChatRemoveSchema, pingSchema, actionTriggerSchema, wizardPerformSchema, wizardSpeakSchema, wizardInterruptSchema, wizardActSchema, wizardLookupSchema, wizardSkillSchema, wizardWorkDoneSchema, wizardWorkAskSchema, wizardWorkSaySchema, wizardDebugSchema, wizardHeardSchema, audioChunkSchema, audioEndSchema, coenSpeakSchema, coenPerformSchema, coenHeardSchema]);
export type BackendToMod = z.infer<typeof backendToModSchema>;

// ── Mod → backend ────────────────────────────────────────────────────────────

/** Sent after every connect. Rebuild the connection's state from it. */
export const helloSchema = z.object({
  ...incoming,
  type: z.literal("hello"),
  plugin_version: z.string().max(64),
  server_version: z.string().max(64),
  /** What this server really supports. Never send an action that isn't in here. */
  actions: z.array(z.object({ action: z.string().min(1).max(128), description: z.string().max(1024) })).max(500),
  online_players: z.array(minecraftPlayerSchema).max(2000),
});
export type MinecraftHello = z.infer<typeof helloSchema>;

export const pongSchema = z.object({
  ...incoming,
  type: z.literal("pong"),
  request_id: requestId.optional(),
});
export type MinecraftPong = z.infer<typeof pongSchema>;

export const ACTION_RESULT_STATUSES = ["ok", "unknown_action", "player_offline", "rejected", "invalid", "error"] as const;
export type ActionResultStatus = (typeof ACTION_RESULT_STATUSES)[number];

/**
 * Exactly one per action.trigger. `message` is set for unknown_action ("No
 * action named X"), invalid ("action is required", "player_uuid must be a
 * UUID"), and rejected: a snake_case reason code (the action's own check,
 * e.g. no_room or not_survival; safe_zone in the rift; control.minion's codes,
 * as in control.rejected) or, from event.loot_crate, a sentence.
 */
export const actionResultSchema = z.object({
  ...incoming,
  type: z.literal("action.result"),
  request_id: requestId.optional(),
  /** Missing only when the trigger had no action. */
  action: z.string().max(128).optional(),
  status: z.enum(ACTION_RESULT_STATUSES),
  message: z.string().max(1024).optional(),
});
export type MinecraftActionResult = z.infer<typeof actionResultSchema>;

/**
 * The effect actually happened. Also sent for actions started with in-game
 * commands (source "command", no request_id), so a matching trigger may not exist.
 */
export const actionFiredSchema = z.object({
  ...incoming,
  type: z.literal("action.fired"),
  request_id: requestId.optional(),
  action: z.string().min(1).max(128),
  player: minecraftPlayerSchema,
  streamer_id: z.string().max(64).optional(),
  viewer_name: z.string().max(64),
  source: z.enum(["websocket", "command"]),
});
export type MinecraftActionFired = z.infer<typeof actionFiredSchema>;

export const MOD_ERROR_CODES = ["invalid_message", "unsupported_version", "unknown_type"] as const;

/** A message of ours the mod could not handle at all. */
export const modErrorSchema = z.object({
  ...incoming,
  type: z.literal("error"),
  request_id: requestId.optional(),
  code: z.enum(MOD_ERROR_CODES),
  message: z.string().max(1024),
});
export type MinecraftModError = z.infer<typeof modErrorSchema>;

/**
 * Who is in which village right now (only villages with players), sent when that changes and after every hello. It
 * replaces the last one.
 */
export const villagePresenceSchema = z.object({
  ...incoming,
  type: z.literal("village.presence"),
  villages: z
    .array(z.object({ village: villageIdSchema, players: z.array(guidSchema).min(1).max(VILLAGER_MAX_PLAYERS) }))
    .max(VILLAGER_MAX_VILLAGES),
});
export type MinecraftVillagePresence = z.infer<typeof villagePresenceSchema>;

/** A villager.say is over: spoken, or not (no villager could say it, or it was cut off). */
export const villagerDoneSchema = z.object({
  ...incoming,
  type: z.literal("villager.done"),
  village: villageIdSchema,
  stream_id: requestId,
  spoken: z.boolean(),
});
export type MinecraftVillagerDone = z.infer<typeof villagerDoneSchema>;

/**
 * The Wizard's test mode (`/sw testmode on|off`), sent after every hello and when it changes: while on, ws-server lets
 * him do whatever he is asked (no refusing, no temper or fights, no fair-play gift limits, no hourly cap).
 */
export const wizardModeSchema = z.object({
  ...incoming,
  type: z.literal("wizard.mode"),
  test_mode: z.boolean(),
});
export type MinecraftWizardMode = z.infer<typeof wizardModeSchema>;

export const modToBackendSchema = z.discriminatedUnion("type", [
  villagePresenceSchema,
  wizardModeSchema,
  villagerDoneSchema,
  helloSchema,
  pongSchema,
  actionResultSchema,
  actionFiredSchema,
  modErrorSchema,
  ...minecraftPlayerEventSchemas,
]);
export type ModToBackend = z.infer<typeof modToBackendSchema>;
export type ModToBackendType = ModToBackend["type"];

const KNOWN_TYPES: ReadonlySet<string> = new Set(modToBackendSchema.options.map((option) => option.shape.type.value));

export type ParsedModMessage =
  | { ok: true; msg: ModToBackend }
  /** Not JSON, or not an object with a string `type`. */
  | { ok: false; reason: "malformed_json" }
  /** A type this build doesn't know (yet): skip it. */
  | { ok: false; reason: "unknown_type"; type: string }
  /** A known type with the wrong shape. */
  | { ok: false; reason: "malformed"; type: ModToBackendType };

/** One text frame from the mod, parsed. Never throws. */
export function parseModMessage(raw: string): ParsedModMessage {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return { ok: false, reason: "malformed_json" };
  }
  const type = typeof json === "object" && json !== null && !Array.isArray(json) ? (json as { type?: unknown }).type : undefined;
  if (typeof type !== "string") return { ok: false, reason: "malformed_json" };
  if (!KNOWN_TYPES.has(type)) return { ok: false, reason: "unknown_type", type: type.slice(0, 64) };
  const parsed = modToBackendSchema.safeParse(json);
  return parsed.success ? { ok: true, msg: parsed.data } : { ok: false, reason: "malformed", type: type as ModToBackendType };
}
