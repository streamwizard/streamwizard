import type { Audience, Cooldown } from "@repo/workflows/audience/schema";
import { sameButton } from "@repo/workflows/catalog/discord-fields";
import { getStep } from "@repo/workflows/catalog/registry";
import { evaluateCondition, type Condition } from "@repo/workflows/conditions/evaluate";
import { globalScope } from "@repo/workflows/variables/resolve";
import { eventValues } from "@repo/workflows/events/member-values";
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
  commandName?: string;
  buttonName?: string;
  /** "" is every server of the streamer. */
  serverId?: string;
  roleId?: string;
  voiceId?: string;
};

function parseConfig(trigger: StoredTrigger, event: NeutralEvent): TriggerConfig | null {
  const step = getStep(trigger.trigger_type);
  if (!step || step.kind !== "trigger" || step.event !== event.type) return null;
  const parsed = step.config.safeParse(trigger.config);
  return parsed.success ? (parsed.data as TriggerConfig) : null;
}

/**
 * Does a saved trigger want this event? Pure: the trigger's type must listen
 * to the event, then its own settings (command, reward, gifted subs, button,
 * role, voice channel, server, filter) must agree. A trigger whose stored config no longer
 * parses never matches. "Who can use this?" and cooldowns need lookups and
 * state: see `usageRules`.
 */
export function triggerMatches(trigger: StoredTrigger, event: NeutralEvent): boolean {
  const config = parseConfig(trigger, event);
  if (!config) return false;

  // Aimed at one workflow: the one whose schedule came due, the one picked in the command, or the one the button belongs to.
  if ((event.type === "schedule.time" || event.type === "command.used" || event.type === "button.pressed") && event.data.workflowId !== trigger.workflow_id) return false;
  if (config.command) {
    if (event.type !== "stream.chat_message") return false;
    const first = event.data.text.trim().split(/\s+/, 1)[0] ?? "";
    if (first.toLowerCase() !== config.command.toLowerCase()) return false;
  }
  if (config.rewardId !== undefined) {
    if (event.type !== "stream.redemption" || event.data.reward.id !== config.rewardId) return false;
  }
  if (config.commandName !== undefined && !(event.type === "discord.command_used" && event.data.command === config.commandName)) return false;
  if (config.buttonName !== undefined && !(event.type === "discord.button_clicked" && sameButton(event.data.button, config.buttonName))) return false;
  if (config.serverId && !("server" in event.data && event.data.server?.id === config.serverId)) return false;
  if (config.roleId !== undefined && !("role" in event.data && event.data.role.id === config.roleId)) return false;
  if (config.voiceId !== undefined && !("voice" in event.data && event.data.voice.id === config.voiceId)) return false;
  if (event.type === "stream.subscribe" && event.data.isGift && !config.includeGifted) return false;
  if (config.filter && !evaluateCondition(config.filter, { event: eventValues(event), ...globalScope() })) return false;
  return true;
}

/**
 * How much earlier than the bot the engine lets a command go again. The bot
 * starts its cooldown first, so counting to the same second here would drop
 * a command the bot just let through.
 */
const COMMAND_HEAD_START_SECONDS = 10;

/**
 * What is left of a command's cooldown. The bot keeps to it by itself, but
 * forgets it on a restart, and the bots don't know each other's. Null when it
 * is too short to matter.
 */
export function commandCooldown(event: NeutralEvent, now: number): { commandId: string; cooldown: Cooldown } | null {
  if (event.type !== "command.used" || !event.data.cooldown) return null;
  const { commandId, globalSeconds, userSeconds } = event.data.cooldown;
  const gone = COMMAND_HEAD_START_SECONDS + Math.max(0, Math.ceil((now - Date.parse(event.occurredAt)) / 1000));
  const cooldown = { globalSeconds: Math.max(0, globalSeconds - gone), userSeconds: Math.max(0, userSeconds - gone) };
  return cooldown.globalSeconds + cooldown.userSeconds > 0 ? { commandId, cooldown } : null;
}

/** The cooldown of a trigger people set off themselves, with who may do that when it's in chat. Null for triggers without them. */
export function usageRules(trigger: StoredTrigger, event: NeutralEvent): { who: Audience | null; cooldown: Cooldown } | null {
  const config = parseConfig(trigger, event);
  return config?.cooldown ? { who: config.who ?? null, cooldown: config.cooldown } : null;
}

/** Whether this trigger only wants the event while the streamer is live on Twitch (the camera triggers have the setting). */
export function onlyWhileLive(trigger: StoredTrigger, event: NeutralEvent): boolean {
  return parseConfig(trigger, event)?.onlyLive ?? false;
}
