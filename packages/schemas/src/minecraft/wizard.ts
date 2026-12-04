import { z } from "zod";

// The Wizard: a mob a viewer summons with the "Ask the Wizard" redeem
// (action wizard.ask). ws-server's brain answers in character and picks what
// he does: preset spells (wizard/spell/WizardSpell.java), vanilla commands,
// the mod's own actions, walking, guarding, and (his own choice only)
// attacking whoever annoyed him. The mod runs the actions and enforces the
// hard rules (wizard/agent/WizardGuard.java). The ids are a contract between
// the two: keep both sides and the descriptions in step.

export const WIZARD_SPELLS = [
  // Effects on the streamer
  { id: "levitate", group: "effect", description: "The streamer floats up into the air for a few seconds, then drifts down safely." },
  { id: "speed", group: "effect", description: "The streamer runs very fast for a while." },
  { id: "slowness", group: "effect", description: "The streamer moves very slowly for a while." },
  { id: "moon_jump", group: "effect", description: "The streamer can jump extremely high for a while." },
  { id: "glow", group: "effect", description: "The streamer glows and can be seen through walls for a while." },
  { id: "shrink", group: "effect", description: "The streamer becomes tiny for a while." },
  { id: "grow", group: "effect", description: "The streamer becomes a giant for a while." },
  { id: "invisible", group: "effect", description: "The streamer turns invisible for a while." },
  { id: "darkness", group: "effect", description: "The world goes dark around the streamer for a few seconds." },
  // Summons and conjuring
  { id: "chicken_rain", group: "summon", description: "Chickens rain from the sky around the streamer." },
  { id: "firework_show", group: "summon", description: "A firework show bursts around the streamer." },
  { id: "cake", group: "summon", description: "A cake appears in the streamer's inventory as a gift." },
  { id: "sheep_party", group: "summon", description: "A herd of rainbow-coloured party sheep appears around the streamer for a short while." },
  { id: "bat_swarm", group: "summon", description: "A swarm of bats bursts out around the streamer." },
  // Transformations
  { id: "polymorph", group: "transform", description: "Nearby hostile monsters turn into chickens." },
  { id: "gold_ring", group: "transform", description: "A shimmering ring of gold blocks appears around the streamer for a moment (just an illusion)." },
  { id: "flower_ring", group: "transform", description: "A ring of flowers blooms around the streamer for a moment (just an illusion)." },
  // Movement tricks
  { id: "blink", group: "movement", description: "The streamer is teleported a short distance to a random safe spot." },
  { id: "skyward", group: "movement", description: "The streamer is launched high into the sky and floats down slowly." },
  { id: "swap", group: "movement", description: "The streamer swaps places with the nearest animal or monster." },
] as const;

export type WizardSpellId = (typeof WIZARD_SPELLS)[number]["id"];
export const WIZARD_SPELL_IDS = WIZARD_SPELLS.map((s) => s.id) as [WizardSpellId, ...WizardSpellId[]];
export const wizardSpellSchema = z.enum(WIZARD_SPELL_IDS);
/** A spell, or "none" when the answer is words only. */
export const wizardSpellChoiceSchema = z.enum([...WIZARD_SPELL_IDS, "none"]);
export type WizardSpellChoice = z.infer<typeof wizardSpellChoiceSchema>;

/** How the Wizard delivers the line: picks his gesture. */
export const WIZARD_MOODS = ["amused", "mysterious", "grumpy", "proud", "dramatic"] as const;
export const wizardMoodSchema = z.enum(WIZARD_MOODS);
export type WizardMood = z.infer<typeof wizardMoodSchema>;

/**
 * Sound effects he may add to a line, played at him as he speaks it. A short, curated list so the brain can never
 * pick something loud, server-wide or broken; the mod maps each name to a vanilla sound (wizard/WizardSounds.java,
 * keep the two in sync).
 */
export const WIZARD_SOUNDS = [
  "thunder", "cackle", "chime", "bell", "door_creak", "goat_scream", "level_up", "anvil",
  "cast", "summon", "teleport", "villager_hmm", "cave", "splash", "pop", "ghast_wail",
] as const;
export const wizardSoundSchema = z.enum(WIZARD_SOUNDS);
export type WizardSound = z.infer<typeof wizardSoundSchema>;

/**
 * Lookups he can make while he thinks (Claude tool calls, answered by the mod with wizard.lookup_result). All
 * read-only, and all about the player he deals with this turn (the asker): the mod enforces that, never shows
 * another player's position, and has no seed lookup.
 */
export const WIZARD_LOOKUP_TOOLS = ["world_info", "player_info", "recent_activity", "find_structure", "find_ore"] as const;
export type WizardLookupTool = (typeof WIZARD_LOOKUP_TOOLS)[number];
export const WIZARD_STRUCTURES = [
  "village", "pillager_outpost", "mineshaft", "stronghold", "fortress", "bastion", "end_city", "ancient_city",
  "trial_chambers", "woodland_mansion", "ocean_monument", "desert_pyramid", "jungle_temple", "swamp_hut", "igloo",
  "ruined_portal", "shipwreck", "buried_treasure", "trail_ruins",
] as const;
export const WIZARD_ORES = ["diamond", "iron", "gold", "coal", "copper", "emerald", "lapis", "redstone", "ancient_debris"] as const;
const lookupPlayer = z.string().regex(/^[A-Za-z0-9_]{1,16}$/);
/** Each tool's arguments, as the mod takes them. */
export const wizardLookupArgsSchemas = {
  world_info: z.strictObject({}),
  player_info: z.strictObject({ player: lookupPlayer.optional() }),
  recent_activity: z.strictObject({ player: lookupPlayer.optional(), minutes: z.number().int().min(1).max(30).optional() }),
  find_structure: z.strictObject({ structure: z.enum(WIZARD_STRUCTURES) }),
  find_ore: z.strictObject({ ore: z.enum(WIZARD_ORES) }),
} satisfies Record<WizardLookupTool, z.ZodType>;
/** Longest lookup answer the mod sends (characters). */
export const WIZARD_LOOKUP_RESULT_MAX = 2000;

/** Audio sent to the mod: 48 kHz mono signed 16-bit little-endian PCM, as Simple Voice Chat plays it. */
export const WIZARD_AUDIO = { sampleRate: 48_000, frameSamples: 960 } as const;

/**
 * What players say to him through their Simple Voice Chat microphone (wizard.hear): 16 kHz mono signed 16-bit
 * little-endian PCM, in pieces of about 200 ms, one utterance at most 15 s. ws-server transcribes it (ElevenLabs
 * realtime) and sends the text back as wizard.heard.
 */
export const WIZARD_HEARING = { sampleRate: 16_000, chunkMs: 200, maxSeconds: 15 } as const;
/** Why an utterance ended: the speaker went quiet, it ran too long, or they could no longer be heard. */
export const WIZARD_HEAR_ENDS = ["silence", "too_long", "cut"] as const;

/** Turns in one visit, at most: his answer, chat replies and reactions to what he notices. */
export const WIZARD_MAX_TURNS = 100;

/**
 * Why he came, on wizard.arrive: a summon command, a player's very first join (he explains the server to them and
 * their chat), their first step into their own rift (the Hollow: more of his story, and only talk and show there), or
 * a crater to repair (a viewer's rocket blew a hole in the land: he puts nature back with magic, not what players
 * built; `redeemer` names the viewer). A welcome's speech is scripted in the mod (`scripted`, `said`); the AI only
 * answers questions after it. A crater repair opens with a scripted grumble too.
 */
export const WIZARD_OCCASIONS = ["summon", "first_join", "rift_welcome", "crater_repair"] as const;
export type WizardOccasion = (typeof WIZARD_OCCASIONS)[number];

/** Things he notices while he is around (wizard.observe), and may react to by himself. */
export const WIZARD_OBSERVATIONS = [
  "struck", "attacked", "low_health", "died", "mobs_near", "burning", "drowning", "night", "storm", "advancement", "rare_find", "kill", "fight_over",
  // About himself: hurt badly, a boss fight going badly, begging for mercy, spared by a player, survived the monsters,
  // dying (last words), a kill tally, the area cleared, a player killing what was attacking him
  "wizard_hurt", "fight_progress", "begging", "spared", "survived", "dying", "slew", "cleared", "helped",
  // His dragon has landed at the end of a trip with a passenger
  "arrived",
  // Work he set himself to (the work action) is over, and how it went; a player handed him something
  "work_done", "gift",
  // His work needs an answer from a player before it goes on (may he use what is in their chest, where the ore goes)
  "work_ask",
] as const;

/** What he can see of a player (the one he talks to or visits), in words, for the brain. All loosely bounded text. */
export const wizardPlayerViewSchema = z.object({
  name: z.string().max(32),
  health: z.string().max(32).optional(),
  food: z.string().max(16).optional(),
  mode: z.string().max(16).optional(),
  holding: z.string().max(128).optional(),
  offhand: z.string().max(128).optional(),
  armor: z.array(z.string().max(128)).max(4).optional(),
  inventory: z.array(z.string().max(128)).max(20).optional(),
  where: z.string().max(128).optional(),
  recently: z.string().max(512).optional(),
});
export type WizardPlayerView = z.infer<typeof wizardPlayerViewSchema>;

/** The audio stream of one turn: the request id for his first answer, `<request id>:<turn>` after that. */
export function wizardStreamId(requestId: string, turn: number): string {
  return turn === 0 ? requestId : `${requestId}:${turn}`;
}

// ── What he does (wizard.perform / wizard.act) ───────────────────────────────

/** The mod's own actions he may use, on a player (see WizardGuard for who). Traps, minions and himself are left out. */
export const WIZARD_MOD_ACTIONS = [
  "jumpscare.enderman",
  "jumpscare.fake_damage",
  "jumpscare.fireworks",
  "jumpscare.spinning_player",
  "event.launch",
  "event.random_mob_spawn",
  "event.celebration",
  "event.loot_crate",
  "disaster.supernova",
  "disaster.windstorm",
] as const;
export const wizardModActionSchema = z.enum(WIZARD_MOD_ACTIONS);

/** How angry he is at someone, one step at a time: calm, irritated, angry, furious (only then does he strike). */
export const WIZARD_TEMPERS = ["calm", "irritated", "angry", "furious"] as const;
export const wizardTemperSchema = z.enum(WIZARD_TEMPERS);
export type WizardTemper = (typeof WIZARD_TEMPERS)[number];

export const WIZARD_MOVE_MODES = ["follow", "go_to", "stay", "wander"] as const;
/**
 * How he attacks. melee / lightning: a few seconds of staff hits or bolts; rocket: a supernova; the rest are battle
 * spells cast once (the mod's wizard/combat). Each spell ships here only once the mod on the server knows it: the mod
 * refuses a style it doesn't know.
 */
export const WIZARD_ATTACK_STYLES = ["melee", "lightning", "rocket", "chain_lightning", "arcane_orb", "meteor", "frost_lances", "rune_circle", "void_vortex", "spectral_hands", "familiars", "dragon_fire", "dragon_dive"] as const;
/** His battle spells (cast once): what he can show off. */
export const WIZARD_SPELL_STYLES = ["chain_lightning", "arcane_orb", "meteor", "frost_lances", "rune_circle", "void_vortex", "spectral_hands", "familiars"] as const satisfies readonly (typeof WIZARD_ATTACK_STYLES)[number][];
/** What a blast (monsters only) may open with: every style but the rocket. */
export const WIZARD_BLAST_STYLES = WIZARD_ATTACK_STYLES.filter((s) => s !== "rocket") as [
  Exclude<(typeof WIZARD_ATTACK_STYLES)[number], "rocket">,
  ...Exclude<(typeof WIZARD_ATTACK_STYLES)[number], "rocket">[],
];
/**
 * His red dragon (the ride action): mount (it comes to him and he climbs on), dismount, give_ride (the requester rides
 * behind him; only them) and end_ride (it lands to set them down).
 */
export const WIZARD_RIDE_MODES = ["mount", "dismount", "give_ride", "fly_to", "end_ride"] as const;
/** Where his dragon is, as the mod tells it: none here, waiting nearby, carrying him, carrying him and a passenger. */
export const WIZARD_MOUNTS = ["none", "waiting", "riding", "riding_with"] as const;
export const wizardMountSchema = z.enum(WIZARD_MOUNTS);
export type WizardMount = (typeof WIZARD_MOUNTS)[number];
/** Actions per line, at most. */
export const WIZARD_MAX_ACTIONS = 4;

/** Blocks he may set down next to someone (the place action): a furnace or a crafting table, nothing else. */
export const WIZARD_PLACE_BLOCKS = ["furnace", "crafting_table"] as const;

const playerName = z.string().regex(/^[A-Za-z0-9_]{1,16}$/);
const coordinate = z.number().finite().min(-30_000_000).max(30_000_000);

/** One thing he does after a line, as the mod receives it. */
export const wizardActionSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("spell"), id: wizardSpellSchema }),
  /** A vanilla command, run as him with command-block permissions and checked by the mod's guard. */
  z.strictObject({ type: z.literal("command"), command: z.string().trim().min(1).max(256) }),
  z.strictObject({
    type: z.literal("mod_action"),
    action: wizardModActionSchema,
    /** "requester": who asked this turn (the streamer for the Twitch question); "streamer"; or a player name. */
    target: z.union([z.literal("requester"), z.literal("streamer"), playerName]),
    metadata: z.record(z.string().max(64), z.union([z.string().max(256), z.number(), z.boolean(), z.array(z.string().max(64)).max(50)])).optional(),
  }),
  z.strictObject({
    type: z.literal("move"),
    mode: z.enum(WIZARD_MOVE_MODES),
    /** follow / go_to: whom. Default: the requester. */
    player: playerName.optional(),
    /** go_to a spot instead of a player. */
    x: coordinate.optional(),
    y: coordinate.optional(),
    z: coordinate.optional(),
    seconds: z.number().int().min(1).max(180).optional(),
  }),
  /** Fight hostile mobs around a player (default: the requester). */
  z.strictObject({ type: z.literal("guard"), player: playerName.optional(), seconds: z.number().int().min(5).max(180).optional() }),
  /** His own anger only, and only ever at the requester of this line: the mod picks the target, not the brain. */
  z.strictObject({ type: z.literal("attack"), style: z.enum(WIZARD_ATTACK_STYLES), seconds: z.number().int().min(3).max(20).optional() }),
  /**
   * Clear the monsters around the requester with his battle spells, opening with `style`. Needs no anger and may be a
   * reaction to something he noticed: the mod never lets it hurt a player.
   */
  z.strictObject({ type: z.literal("blast"), style: z.enum(WIZARD_BLAST_STYLES), seconds: z.number().int().min(3).max(20).optional() }),
  /** Show off a battle spell at an empty spot near him, away from every player (the mod picks the spot): harmless. */
  z.strictObject({ type: z.literal("showoff"), style: z.enum(WIZARD_SPELL_STYLES) }),
  /** A furnace or crafting table set down at a free spot next to the one he answers. */
  z.strictObject({ type: z.literal("place"), block: z.enum(WIZARD_PLACE_BLOCKS) }),
  /**
   * His dragon: mount, dismount, give the requester a ride, fly somewhere, or set them down (WIZARD_RIDE_MODES).
   * give_ride and fly_to take a place to fly to: the nearest structure of a kind (the mod finds it) or x and z. A
   * give_ride with a place is a whole trip in one order.
   */
  z.strictObject({
    type: z.literal("ride"),
    mode: z.enum(WIZARD_RIDE_MODES),
    structure: z.enum(WIZARD_STRUCTURES).optional(),
    x: coordinate.optional(),
    z: coordinate.optional(),
  }),
  z.strictObject({ type: z.literal("leave") }),
]);
export type WizardAction = z.infer<typeof wizardActionSchema>;
export const wizardActionsSchema = z.array(wizardActionSchema).max(WIZARD_MAX_ACTIONS);

/** How one action went, as the mod reports it in wizard.result. */
export const wizardActionResultSchema = z.object({
  type: z.string().max(32),
  ok: z.boolean(),
  /** The command's feedback or error, or why the guard refused it. */
  message: z.string().max(512).optional(),
});
export type WizardActionResult = z.infer<typeof wizardActionResultSchema>;

// ── His body (wizard.skill / wizard.skill_result) ────────────────────────────

/**
 * The skills of his body (the mod's wizard/body/WizardBody.java): general things a player can do, which the brain
 * strings together when he sets himself to work (brain.ts work()). scan, find and inventory only look; go_to to give
 * walk him somewhere and use his hands, one block or one handover at a time; gather, craft, smelt and hunt do a whole errand
 * by themselves (get so many of an item out of the world, make it from what he carries); open, take and put work with
 * chests, furnaces and other containers. The mod enforces where he may do it.
 */
export const WIZARD_SKILLS = ["scan", "find", "inventory", "go_to", "dig", "place", "use", "pickup", "give", "gather", "craft", "smelt", "hunt", "discard", "open", "take", "put"] as const;
export type WizardSkill = (typeof WIZARD_SKILLS)[number];
/** A block or item id without the namespace ("oak_planks"). */
const thingId = z.string().regex(/^[a-z0-9_]{1,48}$/);
const blockCoordinate = z.number().int().min(-30_000_000).max(30_000_000);
const spot = { x: blockCoordinate, y: blockCoordinate, z: blockCoordinate };
/** Most he moves into or out of a container in one go: a double chest full. */
export const WIZARD_CONTAINER_MOVE_MAX = 64 * 54;
/** A named part of a furnace (input, fuel, output) or brewing stand (bottles, ingredient, fuel). */
export const WIZARD_CONTAINER_PARTS = ["input", "fuel", "output", "bottles", "ingredient"] as const;
const containerPart = z.enum(WIZARD_CONTAINER_PARTS);
/** Each skill's arguments, as the mod takes them (and as the model's tool input). */
export const wizardSkillArgsSchemas = {
  scan: z.strictObject({ radius: z.number().int().min(3).max(50).optional() }),
  find: z.strictObject({ block: thingId }),
  inventory: z.strictObject({}),
  go_to: z.strictObject(spot),
  dig: z.strictObject(spot),
  place: z.strictObject({ block: thingId, ...spot }),
  use: z.strictObject({ ...spot, item: thingId.optional() }),
  pickup: z.strictObject({}),
  give: z.strictObject({ item: thingId, count: z.number().int().min(1).max(576).optional(), player: playerName.optional() }),
  gather: z.strictObject({ item: thingId, count: z.number().int().min(1).max(64).optional() }),
  craft: z.strictObject({ item: thingId, count: z.number().int().min(1).max(64).optional() }),
  smelt: z.strictObject({ item: thingId, count: z.number().int().min(1).max(16).optional() }),
  hunt: z.strictObject({ animal: thingId, count: z.number().int().min(1).max(16).optional() }),
  discard: z.strictObject({ item: thingId, count: z.number().int().min(1).max(64 * 36).optional() }),
  open: z.strictObject(spot),
  take: z.strictObject({ ...spot, item: thingId.optional(), count: z.number().int().min(1).max(WIZARD_CONTAINER_MOVE_MAX).optional(), slot: containerPart.optional() }),
  put: z.strictObject({ ...spot, item: thingId, count: z.number().int().min(1).max(WIZARD_CONTAINER_MOVE_MAX).optional(), slot: containerPart.optional() }),
} satisfies Record<WizardSkill, z.ZodType>;
/** Longest skill result the mod sends (characters): a scan is the longest. */
export const WIZARD_SKILL_RESULT_MAX = 6000;
/** Longest goal of a piece of work, and longest report of how it went (it reaches him as an observation). */
export const WIZARD_WORK_GOAL_MAX = 300;
export const WIZARD_WORK_REPORT_MAX = 240;
/** Longest question his work asks a player (it reaches him as an observation, and he puts it in his own words). */
export const WIZARD_WORK_QUESTION_MAX = 200;
