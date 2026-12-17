import { getStep } from "@repo/workflows/catalog/registry";
import { evaluateCondition, type Condition } from "@repo/workflows/conditions/evaluate";
import type { NeutralEvent } from "@repo/workflows/events/types";

/**
 * Does a saved trigger want this event? Pure: the trigger's type must listen
 * to the event, then its own settings (command, reward, filter) must agree.
 * A trigger whose stored config no longer parses never matches.
 */
export function triggerMatches(trigger: { trigger_type: string; config: unknown }, event: NeutralEvent): boolean {
  const step = getStep(trigger.trigger_type);
  if (!step || step.kind !== "trigger" || step.event !== event.type) return false;
  const parsed = step.config.safeParse(trigger.config);
  if (!parsed.success) return false;
  const config = parsed.data as { command?: string; rewardId?: string; filter?: Condition };

  if (config.command !== undefined) {
    if (event.type !== "stream.chat_message") return false;
    const first = event.data.text.trim().split(/\s+/, 1)[0] ?? "";
    if (first.toLowerCase() !== config.command.toLowerCase()) return false;
  }
  if (config.rewardId !== undefined) {
    if (event.type !== "stream.redemption" || event.data.reward.id !== config.rewardId) return false;
  }
  if (config.filter && !evaluateCondition(config.filter, { event: event.data })) return false;
  return true;
}
