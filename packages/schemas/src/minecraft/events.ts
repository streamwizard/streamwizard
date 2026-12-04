import { z } from "zod";
import { guidSchema } from "../ids";
import { minionModeSchema } from "./actions";
import { COEN_DONE_REASONS, COEN_MAX_LINES, COEN_MAX_PLAYERS, COEN_MAX_TURNS, coenSessionSchema } from "./coen";
import { WIZARD_HEAR_ENDS, WIZARD_LOOKUP_RESULT_MAX, WIZARD_MAX_TURNS, WIZARD_OBSERVATIONS, WIZARD_SKILL_RESULT_MAX, WIZARD_OCCASIONS, wizardActionResultSchema, wizardMountSchema, wizardPlayerViewSchema } from "./wizard";

// Player-shaped events the StreamWizard Minecraft mod sends: { type, player,
// data }. Mirrors listener/PlayerEventListener, rift/RiftService,
// trap/** and control/minion/MinionService in the mod.
//
// Incoming, so objects are not strict: the mod may add keys, and z.object
// drops the ones we don't know. Strings and numbers are bounded because the
// mod is a machine we don't run code on (see validation.md).

const name = z.string().min(1).max(64);
/** A viewer name as the mod echoes it; the mod fills in "Someone" but passes an empty string through. */
const viewerName = z.string().max(64);
const text = z.string().max(1024);
const blockCoord = z.number().int().min(-30_000_000).max(30_000_000);
const count = z.number().int().min(0).max(1_000_000);
const seconds = z.number().min(0).max(1e9);
/** "world", "world_nether", "world_the_end", or a dimension path ("streamwizard_rifts"). */
const worldName = z.string().min(1).max(128);

export const minecraftPlayerSchema = z.object({ uuid: guidSchema, name });
export type MinecraftPlayer = z.infer<typeof minecraftPlayerSchema>;

function event<T extends string, D extends z.ZodType>(type: T, data: D) {
  return z.object({
    v: z.literal(1),
    type: z.literal(type),
    timestamp: z.iso.datetime(),
    player: minecraftPlayerSchema,
    data,
  });
}

// ── Players ──────────────────────────────────────────────────────────────────

export const playerJoinSchema = event("player.join", z.object({}));
export type MinecraftPlayerJoin = z.infer<typeof playerJoinSchema>;
export const playerQuitSchema = event("player.quit", z.object({}));
export type MinecraftPlayerQuit = z.infer<typeof playerQuitSchema>;
export const playerDeathSchema = event("player.death", z.object({ message: text }));
export type MinecraftPlayerDeath = z.infer<typeof playerDeathSchema>;
export const playerWorldChangeSchema = event("player.world_change", z.object({ from: worldName, to: worldName }));
export type MinecraftPlayerWorldChange = z.infer<typeof playerWorldChangeSchema>;

// ── Rifts (the player's hideout from redeems) ────────────────────────────────

/** slot, owner, owner_name and guest come together or not at all. */
const riftData = z.object({
  slot: z.number().int().min(0).max(1_000_000).optional(),
  owner: guidSchema.optional(),
  owner_name: name.optional(),
  guest: z.boolean().optional(),
  /** rift.enter only: the player logged in while inside a rift. */
  rejoin: z.literal(true).optional(),
});

export const riftEnterSchema = event("rift.enter", riftData);
export type MinecraftRiftEnter = z.infer<typeof riftEnterSchema>;
export const riftExitSchema = event("rift.exit", riftData);
export type MinecraftRiftExit = z.infer<typeof riftExitSchema>;

// ── Traps ────────────────────────────────────────────────────────────────────

/** `player` is who the trap was armed on; they may be offline by now. */
const trapCommon = {
  trap: z.string().min(1).max(64),
  /** Unique per redeem. */
  trap_id: guidSchema,
  viewer_name: viewerName,
  viewer_id: z.string().max(64).optional(),
  request_id: z.string().max(128).optional(),
  streamer_id: z.string().max(64).optional(),
};
const trapPlace = { world: worldName, x: blockCoord, y: blockCoord, z: blockCoord, stacks: count };

export const MIMIC_ESCAPE_REASONS = ["time_limit", "player_quit", "player_death", "chunk_unload", "lost", "shutdown"] as const;

export const trapTriggeredSchema = event("trap.triggered", z.object({ ...trapCommon, ...trapPlace }));
export type MinecraftTrapTriggered = z.infer<typeof trapTriggeredSchema>;
export const trapMimicKilledSchema = event(
  "trap.mimic_killed",
  z.object({ ...trapCommon, ...trapPlace, chase_seconds: seconds, killer: name.optional() }),
);
export type MinecraftTrapMimicKilled = z.infer<typeof trapMimicKilledSchema>;
export const trapMimicEscapedSchema = event(
  "trap.mimic_escaped",
  z.object({
    ...trapCommon,
    ...trapPlace,
    chase_seconds: seconds,
    reason: z.enum(MIMIC_ESCAPE_REASONS),
    /** The loot was buried nearby (true) or put back where the chest was (false). */
    buried: z.boolean(),
  }),
);
export type MinecraftTrapMimicEscaped = z.infer<typeof trapMimicEscapedSchema>;
export const trapExpiredSchema = event("trap.expired", z.object(trapCommon));
export type MinecraftTrapExpired = z.infer<typeof trapExpiredSchema>;

// ── Control (minions). `player` is the streamer. ─────────────────────────────

const controlCommon = {
  viewer_name: viewerName,
  viewer_id: z.string().max(64),
  mode: minionModeSchema,
  minion_id: guidSchema,
  request_id: z.string().max(128).optional(),
  streamer_id: z.string().max(64).optional(),
};

export const MINION_END_REASONS = [
  "timeout",
  "killed",
  "streamer_died",
  "streamer_quit",
  "world_change",
  "unloaded",
  "shutdown",
] as const;

export const MINION_REJECT_REASONS = [
  "disabled",
  "missing_viewer_id",
  "invalid_mode",
  "already_controlling",
  "max_duration",
  "streamer_unavailable",
  "world_blacklisted",
  "safe_zone",
  "boss_nearby",
  "max_minions",
  "cancelled",
  "no_safe_spot",
  "spawn_blocked",
] as const;

/** Start forwarding this viewer's chat commands as control.input. */
export const controlStartedSchema = event(
  "control.started",
  z.object({
    ...controlCommon,
    /** Seconds. */
    duration: count,
    /** Entity id path ("fox"). */
    mob_type: z.string().min(1).max(64),
    baby: z.boolean(),
  }),
);
export type MinecraftControlStarted = z.infer<typeof controlStartedSchema>;
export const controlExtendedSchema = event(
  "control.extended",
  z.object({
    ...controlCommon,
    /** Seconds left now. */
    duration: count,
    /** Seconds added by this redeem. */
    added: count,
  }),
);
export type MinecraftControlExtended = z.infer<typeof controlExtendedSchema>;
/** Stop forwarding; this is where to refund or reward. */
export const controlEndedSchema = event(
  "control.ended",
  z.object({
    ...controlCommon,
    reason: z.enum(MINION_END_REASONS),
    stats: z.object({
      commands_used: count,
      damage_dealt: z.number().min(0).max(1e9),
      mobs_killed: count,
      items_stolen: count,
      items_fetched: count,
      blocks_mined: count,
      time_alive_seconds: seconds,
    }),
  }),
);
export type MinecraftControlEnded = z.infer<typeof controlEndedSchema>;
/** No minion was made. Not sent when the streamer is offline (action.result says player_offline). */
export const controlRejectedSchema = event(
  "control.rejected",
  z.object({
    viewer_name: viewerName,
    viewer_id: z.string().max(64).optional(),
    mode: minionModeSchema.optional(),
    reason: z.enum(MINION_REJECT_REASONS),
    request_id: z.string().max(128).optional(),
    streamer_id: z.string().max(64).optional(),
  }),
);
export type MinecraftControlRejected = z.infer<typeof controlRejectedSchema>;

// ── Loot crates. The key is `viewer`, not `viewer_name`. ─────────────────────

const crateData = z.object({ pool: z.string().min(1).max(64), viewer: viewerName, world: worldName, x: blockCoord, y: blockCoord, z: blockCoord });

/** `player` is who the crate was dropped for. */
export const crateLandedSchema = event("crate.landed", crateData);
export type MinecraftCrateLanded = z.infer<typeof crateLandedSchema>;
/** `player` is who opened it. */
export const crateClaimedSchema = event("crate.claimed", crateData);
export type MinecraftCrateClaimed = z.infer<typeof crateClaimedSchema>;

// ── The Wizard ───────────────────────────────────────────────────────────────

export const WIZARD_DONE_REASONS = ["no_answer", "player_left", "interrupted", "shutdown", "slain"] as const;

/** How often each player hit him this visit, counted by the mod: exact, unlike what the brain recalls. */
const wizardHits = z
  .array(z.object({ name: z.string().max(32), uuid: z.string().max(36), count: z.number().int().min(1).max(100_000) }))
  .max(50)
  .optional();

/** A wizard.ask is over: `player` is who he visited. Settles the redeem behind request_id. */
export const wizardDoneSchema = event(
  "wizard.done",
  z.object({
    request_id: z.string().max(128).optional(),
    /** He answered (and cast, if he had a spell). */
    completed: z.boolean(),
    reason: z.enum(WIZARD_DONE_REASONS).optional(),
    /** Actions he ran during the visit. */
    actions: z.number().int().min(0).optional(),
    hits: wizardHits,
    /** reason "slain": the player who dealt the killing blow (missing when monsters killed him). */
    killer: z.object({ uuid: z.string().max(36), name: z.string().max(64) }).optional(),
  }),
);
export type MinecraftWizardDone = z.infer<typeof wizardDoneSchema>;

/** One line said near him: who, what, and how (typed or aloud, looking at him or not). */
const wizardChatLine = z.object({
  name: z.string().min(1).max(32),
  uuid: z.string().max(36),
  message: z.string().min(1).max(256),
  voice: z.boolean().optional(),
  looking: z.boolean().optional(),
});

/**
 * Someone near him said something in Minecraft chat while he stayed to talk: `player` is who said it. ws-server
 * answers with wizard.perform for the same request_id and turn. Never spoken or shown as it is.
 */
export const wizardChatSchema = event(
  "wizard.chat",
  z.object({
    request_id: z.string().min(1).max(128),
    turn: z.number().int().min(1).max(WIZARD_MAX_TURNS),
    message: z.string().min(1).max(256),
    /** `message` was spoken into a microphone and transcribed (wizard.hear), not typed. */
    voice: z.boolean().optional(),
    /** The speaker was looking at him while they said it. */
    looking: z.boolean().optional(),
    /**
     * Everything said near him since he last spoke, oldest first, when it was more than one line or more than one
     * speaker; the first is `message` from `player`. He may answer them all in one reply.
     */
    lines: z.array(wizardChatLine).max(6).optional(),
    /** What he sees, for the brain: players near him (name, blocks away), what he is doing, hostile mobs near. */
    nearby: z.array(z.object({ name: z.string().max(32), distance: z.number().min(0) })).max(50).optional(),
    task: z.string().max(64).optional(),
    /** Where his dragon is: none here, waiting nearby, carrying him (riding_with: and a passenger). */
    mount: wizardMountSchema.optional(),
    hostiles: z.number().int().min(0).optional(),
    /** The player this is about, as he sees them: health, gear, inventory, where, what they did lately. */
    player: wizardPlayerViewSchema.optional(),
    hits: wizardHits,
  }),
);
export type MinecraftWizardChat = z.infer<typeof wizardChatSchema>;

/**
 * Something happened near him that he may react to by himself: `player` is whom it is about. ws-server asks the brain,
 * which may stay silent; a reaction comes back as wizard.perform (or wizard.act, actions only) for the same turn.
 */
export const wizardObserveSchema = event(
  "wizard.observe",
  z.object({
    request_id: z.string().min(1).max(128),
    turn: z.number().int().min(1).max(WIZARD_MAX_TURNS),
    kind: z.enum(WIZARD_OBSERVATIONS),
    /** What happened, in words ("Jochemwhite_ is attacked by a zombie, 4 hearts left"). */
    detail: z.string().min(1).max(256),
    nearby: z.array(z.object({ name: z.string().max(32), distance: z.number().min(0) })).max(50).optional(),
    task: z.string().max(64).optional(),
    /** Where his dragon is: none here, waiting nearby, carrying him (riding_with: and a passenger). */
    mount: wizardMountSchema.optional(),
    hostiles: z.number().int().min(0).optional(),
    /** The player this is about, as he sees them: health, gear, inventory, where, what they did lately. */
    player: wizardPlayerViewSchema.optional(),
    hits: wizardHits,
  }),
);
export type MinecraftWizardObserve = z.infer<typeof wizardObserveSchema>;

/**
 * He came in game without a redeem: the summon command (/sw wizard summon), or a welcome (`occasion`). No viewer, no
 * question. `player` is whom he came to; ws-server answers with his greeting (or welcome speech) as wizard.perform
 * turn 0.
 */
export const wizardArriveSchema = event(
  "wizard.arrive",
  z.object({
    request_id: z.string().min(1).max(128),
    nearby: z.array(z.object({ name: z.string().max(32), distance: z.number().min(0) })).max(50).optional(),
    task: z.string().max(64).optional(),
    /** Where his dragon is: none here, waiting nearby, carrying him (riding_with: and a passenger). */
    mount: wizardMountSchema.optional(),
    hostiles: z.number().int().min(0).optional(),
    /** The player this is about, as he sees them: health, gear, inventory, where, what they did lately. */
    player: wizardPlayerViewSchema.optional(),
    hits: wizardHits,
    /** Why he came (absent: a summon). */
    occasion: z.enum(WIZARD_OCCASIONS).optional(),
    /** The mod says his first line itself (a welcome speech): ws-server runs no turn 0 and answers from turn 1 on. */
    scripted: z.boolean().optional(),
    /** That scripted speech, for the conversation and his journal. */
    said: z.string().max(3000).optional(),
    /** The viewer whose redeem brought him (crater_repair: who dropped the rocket). */
    redeemer: z.string().max(64).optional(),
  }),
);
export type MinecraftWizardArrive = z.infer<typeof wizardArriveSchema>;

/**
 * A piece of what `player` says into their Simple Voice Chat microphone near a listening Wizard: 16 kHz mono s16le
 * (WIZARD_HEARING), base64. `utterance` counts per player, `seq` from 0 within it; the last piece has `end` (its pcm
 * may be empty). ws-server transcribes the utterance and answers with wizard.heard. Never stored.
 */
export const wizardHearSchema = event(
  "wizard.hear",
  z.object({
    request_id: z.string().min(1).max(128),
    utterance: z.number().int().min(0),
    seq: z.number().int().min(0).max(1_000),
    pcm: z.string().max(65_536).regex(/^[A-Za-z0-9+/]*={0,2}$/),
    end: z.boolean().optional(),
    reason: z.enum(WIZARD_HEAR_ENDS).optional(),
    /** With `end`: they looked at him for most of it. */
    looking: z.boolean().optional(),
    /** He was talking when this utterance started: it may be his own voice coming back through their microphone. */
    during_speech: z.boolean().optional(),
  }),
);
export type MinecraftWizardHear = z.infer<typeof wizardHearSchema>;

/** How far he got before he was cut off (wizard.interrupt): milliseconds of his voice that played. */
export const wizardInterruptedSchema = event(
  "wizard.interrupted",
  z.object({
    request_id: z.string().min(1).max(128),
    turn: z.number().int().min(0).max(WIZARD_MAX_TURNS),
    played_ms: z.number().int().min(0),
    /** Cut off in the game, not by ws-server: why ("struck": a player hit him) and by whom. */
    reason: z.string().max(32).optional(),
    by: z.string().max(32).optional(),
  }),
);
export type MinecraftWizardInterrupted = z.infer<typeof wizardInterruptedSchema>;

/** How the actions of one turn (or its repair) went. ws-server may repair failed commands once. */
export const wizardResultSchema = event(
  "wizard.result",
  z.object({
    request_id: z.string().min(1).max(128),
    turn: z.number().int().min(0).max(WIZARD_MAX_TURNS),
    /** True for the results of a wizard.act. */
    repair: z.boolean().optional(),
    results: z.array(wizardActionResultSchema).max(8),
  }),
);
export type MinecraftWizardResult = z.infer<typeof wizardResultSchema>;

/** The answer to a wizard.lookup (same call_id); `player` is whom it was about (the asker). */
export const wizardLookupResultSchema = event(
  "wizard.lookup_result",
  z.object({
    request_id: z.string().min(1).max(128),
    turn: z.number().int().min(0).max(WIZARD_MAX_TURNS),
    call_id: z.string().min(1).max(64),
    ok: z.boolean(),
    result: z.string().max(WIZARD_LOOKUP_RESULT_MAX),
  }),
);
export type MinecraftWizardLookupResult = z.infer<typeof wizardLookupResultSchema>;

/**
 * How a wizard.skill went (same call_id), in words for the brain; `player` is who the work is for. `interrupted`:
 * it was cut short because he got something else to do (a new task, the visit ending), so the work stops there.
 */
export const wizardSkillResultSchema = event(
  "wizard.skill_result",
  z.object({
    request_id: z.string().min(1).max(128),
    call_id: z.string().min(1).max(64),
    ok: z.boolean(),
    result: z.string().max(WIZARD_SKILL_RESULT_MAX),
    interrupted: z.boolean().optional(),
  }),
);
export type MinecraftWizardSkillResult = z.infer<typeof wizardSkillResultSchema>;

// ── AI Coen ──────────────────────────────────────────────────────────────────

const coenPlayers = z.array(z.object({ name: z.string().regex(/^[A-Za-z0-9_]{1,16}$/), uuid: guidSchema })).max(COEN_MAX_PLAYERS);

/**
 * A Coen starts a talk with the players who walked up to him (`player`: the first of them; `players`: everyone in
 * it). ws-server answers with his greeting, coen.perform turn 0.
 */
export const coenMeetSchema = event(
  "coen.meet",
  z.object({
    session: coenSessionSchema,
    /** Where this Coen lives ("plains village", "desert village"), if he is a village's Coen. */
    village: z.string().max(64).optional(),
    players: coenPlayers.min(1),
    time: z.enum(["day", "night"]).optional(),
    weather: z.enum(["clear", "rain", "thunder"]).optional(),
    /** A player right-clicked him: they want to talk (also when he was leaving them alone). */
    asked: z.boolean().optional(),
  }),
);
export type MinecraftCoenMeet = z.infer<typeof coenMeetSchema>;

/** What was said to him since his last line (`player`: the first speaker). ws-server answers with coen.perform. */
export const coenChatSchema = event(
  "coen.chat",
  z.object({
    session: coenSessionSchema,
    turn: z.number().int().min(1).max(COEN_MAX_TURNS),
    lines: z
      .array(
        z.object({
          name: z.string().regex(/^[A-Za-z0-9_]{1,16}$/),
          uuid: guidSchema,
          message: z.string().min(1).max(256),
          /** Said into the microphone, not typed. */
          voice: z.boolean().optional(),
        }),
      )
      .min(1)
      .max(COEN_MAX_LINES),
    /** Everyone in the talk now. */
    players: coenPlayers,
  }),
);
export type MinecraftCoenChat = z.infer<typeof coenChatSchema>;

/** The talk is over (`player`: one of its players). ws-server writes his memory of it. */
export const coenDoneSchema = event("coen.done", z.object({ session: coenSessionSchema, reason: z.enum(COEN_DONE_REASONS) }));
export type MinecraftCoenDone = z.infer<typeof coenDoneSchema>;

/** `player` killed a Coen. He remembers. */
export const coenKilledSchema = event("coen.killed", z.object({ village: z.string().max(64).optional() }));
export type MinecraftCoenKilled = z.infer<typeof coenKilledSchema>;

/** A piece of what `player` says into their microphone during a talk: as wizard.hear, answered with coen.heard. */
export const coenHearSchema = event(
  "coen.hear",
  z.object({
    session: coenSessionSchema,
    utterance: z.number().int().min(0),
    seq: z.number().int().min(0).max(1_000),
    pcm: z.string().max(65_536).regex(/^[A-Za-z0-9+/]*={0,2}$/),
    end: z.boolean().optional(),
    reason: z.enum(WIZARD_HEAR_ENDS).optional(),
    /** He was talking when this utterance started: it may be his own voice coming back through their microphone. */
    during_speech: z.boolean().optional(),
  }),
);
export type MinecraftCoenHear = z.infer<typeof coenHearSchema>;

export const minecraftPlayerEventSchemas = [
  playerJoinSchema,
  playerQuitSchema,
  playerDeathSchema,
  playerWorldChangeSchema,
  riftEnterSchema,
  riftExitSchema,
  trapTriggeredSchema,
  trapMimicKilledSchema,
  trapMimicEscapedSchema,
  trapExpiredSchema,
  controlStartedSchema,
  controlExtendedSchema,
  controlEndedSchema,
  controlRejectedSchema,
  crateLandedSchema,
  crateClaimedSchema,
  wizardDoneSchema,
  wizardChatSchema,
  wizardResultSchema,
  wizardArriveSchema,
  wizardObserveSchema,
  wizardLookupResultSchema,
  wizardSkillResultSchema,
  wizardHearSchema,
  wizardInterruptedSchema,
  coenMeetSchema,
  coenChatSchema,
  coenDoneSchema,
  coenKilledSchema,
  coenHearSchema,
] as const;
