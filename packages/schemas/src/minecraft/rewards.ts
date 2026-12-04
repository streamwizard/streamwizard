import { z } from "zod";
import { actionTriggerSchema, type ActionTrigger, type MinecraftActionKey } from "./actions";

// Channel-point rewards that run a Minecraft mod action (ws-server
// modules/minecraft/rewards). The Twitch fields use the names of Helix
// "Create Custom Rewards" and its limits; `action` and `metadata_template`
// say what a redeem does. Stored in minecraft_channel_point_rewards.
//
// A template is an action.trigger metadata object whose strings may hold
// placeholders, filled from the redemption. A string that ends up empty is
// dropped, since the action schemas reject empty strings.

export const REWARD_PLACEHOLDERS = ["user_id", "user_login", "user_name", "user_input"] as const;
export type RewardPlaceholder = (typeof REWARD_PLACEHOLDERS)[number];
export type RedeemerFields = Record<RewardPlaceholder, string>;

const PLACEHOLDER = /\{(user_id|user_login|user_name|user_input)\}/g;

export const MINECRAFT_ACTION_KEYS = actionTriggerSchema.options.map((option) => option.shape.action.value) as MinecraftActionKey[];

/** Twitch's limits on a custom reward. */
export const TWITCH_REWARD_LIMITS = { title: 45, prompt: 200, maxCooldownSeconds: 604_800, maxRewardsPerChannel: 50 } as const;

export const rewardConfigSchema = z.strictObject({
  title: z.string().trim().min(1).max(TWITCH_REWARD_LIMITS.title),
  cost: z.number().int().min(1).max(2_000_000_000),
  prompt: z.string().max(TWITCH_REWARD_LIMITS.prompt),
  background_color: z.string().regex(/^#[0-9A-Fa-f]{6}$/),
  is_user_input_required: z.boolean(),
  is_max_per_stream_enabled: z.boolean(),
  max_per_stream: z.number().int().min(1),
  is_max_per_user_per_stream_enabled: z.boolean(),
  max_per_user_per_stream: z.number().int().min(1),
  is_global_cooldown_enabled: z.boolean(),
  global_cooldown_seconds: z.number().int().min(1).max(TWITCH_REWARD_LIMITS.maxCooldownSeconds),
  should_redemptions_skip_request_queue: z.boolean(),
  action: z.enum(MINECRAFT_ACTION_KEYS as [MinecraftActionKey, ...MinecraftActionKey[]]),
  metadata_template: z.record(z.string().max(64), z.unknown()),
});
export type RewardConfig = z.infer<typeof rewardConfigSchema>;

/** Fills a template's placeholders. Strings that end up empty (and lists left empty) are dropped. */
export function fillRewardTemplate(value: unknown, redeemer: RedeemerFields): unknown {
  if (typeof value === "string") return value.replace(PLACEHOLDER, (_, key: RewardPlaceholder) => redeemer[key] ?? "");
  if (Array.isArray(value)) return value.map((item) => fillRewardTemplate(item, redeemer)).filter((item) => item !== "");
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      const filled = fillRewardTemplate(item, redeemer);
      if (filled === "" || (Array.isArray(filled) && filled.length === 0)) continue;
      out[key] = filled;
    }
    return out;
  }
  return value;
}

/** The trigger a redeem sends, before the bridge adds type and request_id. */
export function rewardTrigger(
  reward: Pick<RewardConfig, "action" | "metadata_template">,
  redeemer: RedeemerFields,
  target: { player_uuid: string; streamer_id?: string },
): Omit<ActionTrigger, "type" | "request_id" | "v"> {
  const metadata = fillRewardTemplate(reward.metadata_template, redeemer) as Record<string, unknown>;
  return {
    action: reward.action,
    player_uuid: target.player_uuid,
    ...(target.streamer_id ? { streamer_id: target.streamer_id } : {}),
    ...(redeemer.user_name ? { viewer_name: redeemer.user_name.slice(0, 64) } : {}),
    ...(Object.keys(metadata).length ? { metadata } : {}),
  } as Omit<ActionTrigger, "type" | "request_id" | "v">;
}

const SAMPLE_REDEEMER: RedeemerFields = { user_id: "12345678", user_login: "viewer", user_name: "Viewer", user_input: "hello" };

/**
 * Whether the template makes a valid trigger for its action, filled with a
 * sample redeemer. Returns the schema's message on failure.
 */
export function checkRewardTemplate(reward: Pick<RewardConfig, "action" | "metadata_template">): string | null {
  const trigger = rewardTrigger(reward, SAMPLE_REDEEMER, { player_uuid: "069a79f4-44e9-4726-a5be-fca90e38aaf5" });
  const parsed = actionTriggerSchema.safeParse({ ...trigger, type: "action.trigger" });
  return parsed.success ? null : z.prettifyError(parsed.error);
}

/** The Create / Update Custom Reward body for a reward; `is_enabled` is whether it's in rotation. */
export function twitchRewardBody(reward: RewardConfig, inRotation: boolean) {
  return {
    title: reward.title.trim(),
    cost: reward.cost,
    prompt: reward.prompt.trim(),
    is_enabled: inRotation,
    background_color: reward.background_color.toUpperCase(),
    is_user_input_required: reward.is_user_input_required,
    is_max_per_stream_enabled: reward.is_max_per_stream_enabled,
    ...(reward.is_max_per_stream_enabled ? { max_per_stream: reward.max_per_stream } : {}),
    is_max_per_user_per_stream_enabled: reward.is_max_per_user_per_stream_enabled,
    ...(reward.is_max_per_user_per_stream_enabled ? { max_per_user_per_stream: reward.max_per_user_per_stream } : {}),
    is_global_cooldown_enabled: reward.is_global_cooldown_enabled,
    ...(reward.is_global_cooldown_enabled ? { global_cooldown_seconds: reward.global_cooldown_seconds } : {}),
    should_redemptions_skip_request_queue: reward.should_redemptions_skip_request_queue,
  };
}
