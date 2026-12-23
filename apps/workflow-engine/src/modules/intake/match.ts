import type { Audience, Cooldown } from "@repo/workflows/audience/schema";
import { getStep } from "@repo/workflows/catalog/registry";
import { evaluateCondition, type Condition } from "@repo/workflows/conditions/evaluate";
import { globalScope } from "@repo/workflows/variables/resolve";
import type { NeutralEvent } from "@repo/workflows/events/types";

type StoredTrigger = { trigger_type: string; config: unknown; workflow_id?: string };

type TriggerConfig = {
  command?: string;
  rewardId?: string;
  includeGifted?: boolean;
  who?: Audience;
  cooldown?: Cooldown;
  filter?: Condition;
  onlyLive?: boolean;
};

function parseConfig(trigger: StoredTrigger, event: NeutralEvent): TriggerConfig | null {
  const step = getStep(trigger.trigger_type);
  if (!step || step.kind !== "trigger" || step.event !== event.type) return null;
  const parsed = step.config.safeParse(trigger.config);
  return parsed.success ? (parsed.data as TriggerConfig) : null;
}

/**
 * Does a saved trigger want this event? Pure: the trigger's type must listen
 * to the event, then its own settings (command, reward, gifted subs, filter)
 * must agree. A trigger whose stored config no longer parses never matches.
 * "Who can use this?" and cooldowns need lookups and state: see `chatRules`.
 */
export function triggerMatches(trigger: StoredTrigger, event: NeutralEvent): boolean {
  const config = parseConfig(trigger, event);
  if (!config) return false;

  // A schedule event is aimed at the one workflow whose schedule came due.
  if (event.type === "schedule.time" && event.data.workflowId !== trigger.workflow_id) return false;
  if (config.command) {
    if (event.type !== "stream.chat_message") return false;
    const first = event.data.text.trim().split(/\s+/, 1)[0] ?? "";
    if (first.toLowerCase() !== config.command.toLowerCase()) return false;
  }
  if (config.rewardId !== undefined) {
    if (event.type !== "stream.redemption" || event.data.reward.id !== config.rewardId) return false;
  }
  if (event.type === "stream.subscribe" && event.data.isGift && !config.includeGifted) return false;
  if (config.filter && !evaluateCondition(config.filter, { event: event.data, ...globalScope() })) return false;
  return true;
}

/** The chat trigger's audience and cooldown, or null for triggers without them. */
export function chatRules(trigger: StoredTrigger, event: NeutralEvent): { who: Audience; cooldown: Cooldown } | null {
  const config = parseConfig(trigger, event);
  return config?.who && config.cooldown ? { who: config.who, cooldown: config.cooldown } : null;
}

/** Whether this trigger only wants the event while the streamer is live on Twitch (the camera triggers have the setting). */
export function onlyWhileLive(trigger: StoredTrigger, event: NeutralEvent): boolean {
  return parseConfig(trigger, event)?.onlyLive ?? false;
}
