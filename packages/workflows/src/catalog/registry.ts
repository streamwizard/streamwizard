import type { NeutralEventType } from "../events/types";
import { BUTTON_STEPS } from "./button";
import { CAMERA_STEPS } from "./camera";
import { COMMAND_ACTIONS, COMMAND_TRIGGERS } from "./command";
import { DISCORD_STEPS } from "./discord";
import { DISCORD_MEMBER_STEPS } from "./discord-members";
import { DISCORD_MESSAGE_STEPS } from "./discord-messages";
import { DISCORD_POLL_STEPS } from "./discord-polls";
import { DISCORD_TRIGGERS } from "./discord-triggers";
import { FLOW_STEPS } from "./flow";
import { OBS_STEPS } from "./obs";
import { OVERLAY_STEPS } from "./overlay";
import { PHONE_STEPS } from "./phone";
import { QUOTE_STEPS } from "./quote";
import { QUEUE_STEPS } from "./queue";
import { TIMER_STEPS } from "./timer";
import { SCHEDULE_STEPS } from "./schedule";
import { STATE_STEPS } from "./state";
import { TWITCH_STEPS } from "./twitch";
import { TWITCH_CHANNEL_STEPS } from "./twitch-channel";
import { TWITCH_LIVE_STEPS } from "./twitch-live";
import { TWITCH_MODERATION_STEPS } from "./twitch-moderation";
import { TWITCH_REWARD_STEPS } from "./twitch-rewards";
import { TWITCH_VIEWER_STEPS } from "./twitch-viewer";
import { TWITCH_STREAM_STEPS } from "./twitch-stream";
import { TWITCH_ACCOUNT_STEPS } from "./twitch-account";
import { TWITCH_AUTOMOD_STEPS } from "./twitch-automod";
import { TWITCH_BAN_STEPS } from "./twitch-bans";
import { TWITCH_LOOKUP_STEPS } from "./twitch-lookups";
import { TWITCH_SCHEDULE_STEPS } from "./twitch-schedule";
import { isFieldShown, type StepDef, type StepKind, type StepProduct, type StepProvider, type TriggerDef } from "./types";

const ALL_STEPS: readonly StepDef[] = [...COMMAND_TRIGGERS, ...TWITCH_STEPS, ...TWITCH_STREAM_STEPS, ...TWITCH_CHANNEL_STEPS, ...TWITCH_LIVE_STEPS, ...TWITCH_VIEWER_STEPS, ...TWITCH_MODERATION_STEPS, ...TWITCH_BAN_STEPS, ...TWITCH_AUTOMOD_STEPS, ...TWITCH_REWARD_STEPS, ...TWITCH_ACCOUNT_STEPS, ...TWITCH_SCHEDULE_STEPS, ...TWITCH_LOOKUP_STEPS, ...DISCORD_STEPS, ...DISCORD_TRIGGERS, ...DISCORD_MESSAGE_STEPS, ...DISCORD_POLL_STEPS, ...DISCORD_MEMBER_STEPS, ...OVERLAY_STEPS, ...OBS_STEPS, ...CAMERA_STEPS, ...PHONE_STEPS, ...STATE_STEPS, ...COMMAND_ACTIONS, ...QUOTE_STEPS, ...TIMER_STEPS, ...QUEUE_STEPS, ...FLOW_STEPS, ...SCHEDULE_STEPS, ...BUTTON_STEPS];
const BY_TYPE = new Map(ALL_STEPS.map((step) => [step.type, step]));

export function getStep(type: string): StepDef | undefined {
  return BY_TYPE.get(type);
}

export function listSteps(filter: { provider?: StepProvider; kind?: StepKind; includeHidden?: boolean } = {}): StepDef[] {
  return ALL_STEPS.filter(
    (step) =>
      (filter.provider === undefined || step.provider === filter.provider) &&
      (filter.kind === undefined || step.kind === filter.kind) &&
      (filter.includeHidden || !step.hidden),
  );
}

/** Trigger types that listen to one neutral event. */
export function triggersForEvent(event: NeutralEventType): TriggerDef[] {
  return ALL_STEPS.filter((step): step is TriggerDef => step.kind === "trigger" && step.event === event);
}

/** Whether a step can work with what starts the workflow ("Delete the chat message" needs a chat message). */
export function fitsTrigger(step: StepDef, trigger: StepDef): boolean {
  return !step.onlyWith || (trigger.kind === "trigger" && step.onlyWith.includes(trigger.event));
}

/** What a step that doesn't fit its trigger needs: `Only works when "Someone redeems a reward" starts the workflow.` */
export function triggerNeeded(step: StepDef): string {
  const names = (step.onlyWith ?? []).flatMap(triggersForEvent).filter((trigger) => !trigger.hidden).map((trigger) => `"${trigger.label}"`);
  return `Only works when ${names.join(" or ")} starts the workflow.`;
}

/** The product this step needs that isn't in `products`, or null. */
export function missingProduct(step: StepDef, products: readonly string[]): StepProduct | null {
  const product = step.kind === "condition" ? undefined : step.requires?.product;
  return product && !products.includes(product) ? product : null;
}

/** Every product a step needs with these settings: its own, and the one of a choice in them ("Wait for" a button press). */
export function productsFor(step: StepDef, config: Record<string, unknown>): StepProduct[] {
  const own = step.kind === "condition" ? undefined : step.requires?.product;
  const chosen = step.fields.flatMap((field) => (isFieldShown(field, config, step) ? (field.options ?? []).filter((option) => option.value === config[field.key]) : []));
  return [...new Set([own, ...chosen.map((option) => option.product)].filter((product) => product !== undefined))];
}
