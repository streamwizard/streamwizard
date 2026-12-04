import { z } from "zod";
import { guidSchema } from "../ids";

// What the backend may ask the StreamWizard Minecraft mod to do: the
// `action.trigger` message and each action's metadata. Mirrors the mod's
// action classes (org.streamwizard.mod.action/**, crate/LootCrateAction,
// trap/**, control/**).
//
// The mod reads metadata leniently: unknown keys are ignored, numbers may be
// strings, out-of-range numbers are clamped and bad values fall back to the
// default. These schemas are strict on purpose (exact keys, real types, the
// mod's ranges), so a mistake is caught here instead of being silently
// "fixed" by the mod. Ranges and defaults are noted per key; a missing key
// means the mod's default.

/** A Twitch user id or login, a viewer's display name and similar short text. */
const shortText = z.string().min(1).max(64);
const flag = z.boolean();

/** Opaque reputation the mod stores with traps and minions but doesn't act on yet. */
const reputationSchema = z
  .record(z.string().min(1).max(64), z.union([z.string().max(256), z.number(), z.boolean(), z.null()]))
  .refine((value) => Object.keys(value).length <= 32, "at most 32 reputation keys");

/** No metadata at all. */
const noMetadata = z.strictObject({});

// ── Jumpscares (no metadata) ─────────────────────────────────────────────────

// door_scare and welcome_home are deferred: they fire when the player next opens a door.

// ── Events ───────────────────────────────────────────────────────────────────

/** A vanilla entity id path, lowercase ("zombie", "cave_spider"). */
const entityId = z.string().regex(/^[a-z0-9_]{1,64}$/);

export const randomMobSpawnMetadataSchema = z.strictObject({
  /** Mobs to pick from. Default (or nothing valid): zombie. The mod also takes a CSV string; we send arrays. */
  mob_list: z.array(entityId).min(1).max(50).optional(),
  /** Names for the spawned mobs. */
  viewer_list: z.array(shortText).min(1).max(200).optional(),
  /** Default 1. The mod clamps to its limits.max_spawned_mobs (200 by default). */
  amount: z.number().int().min(1).max(200).optional(),
});
export type RandomMobSpawnMetadata = z.infer<typeof randomMobSpawnMetadataSchema>;

export const celebrationMetadataSchema = z.strictObject({
  /** Preset for fireworks, particles, volume and duration; explicit keys override it. Default normal. */
  intensity: z.enum(["low", "normal", "high", "extreme"]).optional(),
  fireworks: z.number().int().min(1).max(15).optional(),
  volume: z.number().min(0).max(2).optional(),
  /** Seconds. */
  duration: z.number().int().min(1).max(10).optional(),
  /** #RGB or #RRGGBB. Anything else can make the mod answer "error". Default white. */
  color: z.string().regex(/^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/).optional(),
  title: z.string().min(1).max(128).optional(),
  subtitle: z.string().min(1).max(128).optional(),
  message: z.string().min(1).max(256).optional(),
  /** Default true. */
  enable_fireworks: flag.optional(),
  /** Default true. */
  enable_sounds: flag.optional(),
  /** Default true. */
  show_title: flag.optional(),
  /** Default true. */
  show_chat: flag.optional(),
  /** Show the title and chat line to everyone in the player's world. Default false. */
  broadcast: flag.optional(),
});
export type CelebrationMetadata = z.infer<typeof celebrationMetadataSchema>;

export const lootCrateMetadataSchema = z.strictObject({
  /** A pool id from the server's config (default pools: common, rare, epic). */
  pool: shortText.optional(),
  /** A named drop spot (implies drop "spot"). Default: a random free one. */
  spot: shortText.optional(),
  /** Where it lands: on a balloon spot, next to the player, or somewhere random. Default: the server's config. */
  drop: z.enum(["spot", "player", "random"]).optional(),
});
export type LootCrateMetadata = z.infer<typeof lootCrateMetadataSchema>;

// ── Disasters ────────────────────────────────────────────────────────────────

export const supernovaMetadataSchema = z.strictObject({
  /** Default 1. */
  level: z.number().int().min(1).max(10).optional(),
  /** Default from the server config. */
  homing: flag.optional(),
  /** Fall speed multiplier. Default 1. */
  speed: z.number().min(0.25).max(4).optional(),
});
export type SupernovaMetadata = z.infer<typeof supernovaMetadataSchema>;

export const WINDSTORM_DIRECTIONS = [
  "north",
  "south",
  "east",
  "west",
  "northeast",
  "northwest",
  "southeast",
  "southwest",
  "random",
] as const;

export const windstormMetadataSchema = z.strictObject({
  /** Sets force and particles; force, intensity and particles override it. */
  level: z.number().int().min(1).max(10).optional(),
  /** Default 0.6. */
  force: z.number().min(0.1).max(2).optional(),
  /** Multiplies force and particles. */
  intensity: z.number().min(0.1).max(2).optional(),
  /** Seconds. Default 15. */
  duration: z.number().int().min(1).max(60).optional(),
  /** Overrides duration. */
  ticks: z.number().int().min(20).max(1200).optional(),
  /** Blocks. Default 20. */
  radius: z.number().min(5).max(50).optional(),
  /** Overrides radius. */
  range: z.number().min(5).max(50).optional(),
  volume: z.number().min(0).max(2).optional(),
  particles: z.number().min(0.1).max(3).optional(),
  /** Overrides particles and volume. Default normal. */
  effects: z.enum(["minimal", "normal", "maximum"]).optional(),
  /** Default all. */
  targets: z.enum(["players", "mobs", "all"]).optional(),
  /** Default false. */
  exclude_flying: flag.optional(),
  /** Default 2. */
  max_velocity: z.number().min(0.5).max(5).optional(),
  /** Default true. */
  distance_falloff: flag.optional(),
  /** Default random (or angle, when set). */
  direction: z.enum(WINDSTORM_DIRECTIONS).optional(),
  /** Degrees, used when direction is missing or random. */
  angle: z.number().min(-360).max(360).optional(),
});
export type WindstormMetadata = z.infer<typeof windstormMetadataSchema>;

// ── Traps ────────────────────────────────────────────────────────────────────

/** The mod's hard cap on trap expiry: 7 days. */
const MAX_TRAP_EXPIRY_SECONDS = 7 * 24 * 60 * 60;

export const mimicMetadataSchema = z.strictObject({
  /** Default: the trigger's viewer_name. */
  viewer_name: shortText.optional(),
  viewer_id: shortText.optional(),
  /** Seconds. Default from the server config (900). */
  expires_after: z.number().int().min(10).max(MAX_TRAP_EXPIRY_SECONDS).optional(),
  reputation: reputationSchema.optional(),
});
export type MimicMetadata = z.infer<typeof mimicMetadataSchema>;

// ── Control (viewer-controlled minions) ──────────────────────────────────────

export const MINION_MODES = ["help", "troll"] as const;
export const minionModeSchema = z.enum(MINION_MODES);
export type MinionMode = z.infer<typeof minionModeSchema>;

export const minionMetadataSchema = z.strictObject({
  viewer_id: shortText,
  mode: minionModeSchema,
  /** Default: the trigger's viewer_name. */
  viewer_name: shortText.optional(),
  /** Seconds. Default and cap from the server config (120 and 300); at least 10 on spawn. */
  duration: z.number().int().min(10).max(3600).optional(),
  reputation: reputationSchema.optional(),
  /** Stored for text-to-speech later. */
  voice_id: z.string().min(1).max(128).optional(),
});
export type MinionMetadata = z.infer<typeof minionMetadataSchema>;

/** mine works in help mode only; the others in both. */
export const MINION_COMMANDS = ["come", "stay", "follow", "guard", "attack", "steal", "mine", "say", "jump"] as const;

export const controlInputMetadataSchema = z.strictObject({
  viewer_id: shortText,
  /** Lowercase, without the "!" (the mod tolerates both; we don't send them). */
  command: z.enum(MINION_COMMANDS),
  args: z.string().min(1).max(256).optional(),
});
export type ControlInputMetadata = z.infer<typeof controlInputMetadataSchema>;

// ── Wizard ───────────────────────────────────────────────────────────────────

export const wizardAskMetadataSchema = z.strictObject({
  /**
   * The viewer's question. ws-server's brain answers it; the mod never shows
   * or speaks it (the Wizard only says what the brain wrote).
   */
  question: z.string().trim().min(1).max(200),
});
export type WizardAskMetadata = z.infer<typeof wizardAskMetadataSchema>;

// ── action.trigger ───────────────────────────────────────────────────────────

/** Twitch serves profile pictures from this host; the mod downloads nothing else. */
export const VIEWER_AVATAR_PREFIX = "https://static-cdn.jtvnw.net/";
export const viewerAvatarSchema = z
  .string()
  .max(512)
  .refine((url) => url.startsWith(VIEWER_AVATAR_PREFIX) && !/[\s"<>\\]/.test(url), "must be a Twitch CDN image URL");

/** Actions that show the viewer's profile picture: ws-server looks it up for these. */
export const AVATAR_ACTIONS: ReadonlySet<string> = new Set(["event.loot_crate"]);

/** Fields every action.trigger has, whatever the action. */
const triggerBase = {
  type: z.literal("action.trigger"),
  /** If present, must be 1. */
  v: z.literal(1).optional(),
  /** Echoed back in action.result, action.fired and the trap and control events. */
  request_id: z.string().min(1).max(128).optional(),
  /** The target player. For control.minion and control.input that is the streamer. */
  player_uuid: guidSchema,
  /** Echoed back in action.fired and the trap and control events. */
  streamer_id: shortText.optional(),
  /** The mod shows "Someone" when missing. */
  viewer_name: shortText.optional(),
  /**
   * The viewer's Twitch profile picture, only from Twitch's image CDN. The
   * loot crate balloon shows it in place of the StreamWizard logo.
   */
  viewer_avatar: viewerAvatarSchema.optional(),
};

function trigger<A extends string, M extends z.ZodType>(action: A, metadata: M) {
  return z.strictObject({ ...triggerBase, action: z.literal(action), metadata: metadata.optional() });
}

export const actionTriggerSchema = z.discriminatedUnion("action", [
  trigger("jumpscare.door_scare", noMetadata),
  trigger("jumpscare.welcome_home", noMetadata),
  trigger("jumpscare.enderman", noMetadata),
  trigger("jumpscare.fake_damage", noMetadata),
  trigger("jumpscare.fireworks", noMetadata),
  trigger("jumpscare.spinning_player", noMetadata),
  trigger("event.launch", noMetadata),
  trigger("event.random_mob_spawn", randomMobSpawnMetadataSchema),
  trigger("event.celebration", celebrationMetadataSchema),
  trigger("event.loot_crate", lootCrateMetadataSchema),
  trigger("disaster.supernova", supernovaMetadataSchema),
  trigger("disaster.windstorm", windstormMetadataSchema),
  trigger("trap.mimic", mimicMetadataSchema),
  trigger("control.minion", minionMetadataSchema),
  trigger("control.input", controlInputMetadataSchema),
  trigger("wizard.ask", wizardAskMetadataSchema),
]);
export type ActionTrigger = z.infer<typeof actionTriggerSchema>;
export type MinecraftActionKey = ActionTrigger["action"];

/**
 * Actions whose "ok" only means accepted: the door scares wait for a door (and
 * send action.fired then), the mimic waits for a chest (trap.* events), a
 * minion's outcome arrives as control.started, control.extended or
 * control.rejected, and the Wizard's as wizard.done once he has answered.
 */
export const DEFERRED_ACTIONS: ReadonlySet<MinecraftActionKey> = new Set([
  "jumpscare.door_scare",
  "jumpscare.welcome_home",
  "trap.mimic",
  "control.minion",
  "wizard.ask",
]);
