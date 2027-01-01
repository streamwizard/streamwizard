import { z } from "zod";
import { sameButton, storedButtons } from "../catalog/discord-fields";
import type { StepProduct } from "../catalog/types";
import type { WorkflowDefinition, WorkflowNode } from "../definition/schema";
import { eventActor, eventMember, eventPerson, eventText } from "../events/person";
import type { NeutralEvent, NeutralEventType } from "../events/types";

/**
 * "Wait for something to happen": what a run is waiting for (a follow, a chat
 * command, ...) and whether an event that just came in is it. The engine
 * keeps one workflow_waits row per waiting run; whoever claims it first (the
 * event or the timeout) moves the run on.
 */

/** A press of a workflow button in Discord: the one event here that isn't from Twitch. */
export const BUTTON_EVENT = "discord.button_clicked";

/** What a "Take a photo of my stream" step waits for. */
export const PHOTO_EVENT = "phone.photo";
/** The streamer goes live: nobody did it, so there is no person in it. */
export const LIVE_EVENT = "stream.online";

/** Events a run can wait for, with how the step names them. */
export const WAITABLE_EVENTS = [
  { value: "stream.follow", label: "A follow" },
  { value: "stream.subscribe", label: "A sub or resub" },
  { value: "stream.gift_sub", label: "Gifted subs" },
  { value: "stream.cheer", label: "A cheer" },
  { value: "stream.redemption", label: "A channel point redemption" },
  { value: "stream.chat_message", label: "A chat message or command" },
  { value: "stream.raid", label: "A raid" },
  { value: LIVE_EVENT, label: "My stream going live" },
  { value: BUTTON_EVENT, label: "A button press in Discord", product: "discord_bot" },
] as const satisfies readonly { value: NeutralEventType; label: string; product?: StepProduct }[];

export type WaitableEvent = (typeof WAITABLE_EVENTS)[number]["value"];

/** What a waiting run's row matches on (workflow_waits.match). */
export const WaitMatchSchema = z.object({
  /** Only this person (the trigger's, for "the same person"): a Twitch user, or for a button press a Discord member. */
  personId: z.string().min(1).optional(),
  /** For chat: only a message starting with this command ("!yes"), any case. Says nothing about other events. */
  command: z.string().min(1).optional(),
  /** For a button press: the messages this run sent, one of which it has to be under. A press never matches without them. */
  messageIds: z.array(z.string().min(1)).optional(),
  /** For a button press: only a button with this name. */
  button: z.string().min(1).optional(),
  /** For a photo of the stream: the photo it asked for. */
  photoId: z.string().min(1).optional(),
});
export type WaitMatch = z.infer<typeof WaitMatchSchema>;

/** The parsed settings of a "Wait for" step. */
export type WaitSettings = { event: WaitableEvent; who: "anyone" | "same"; command: string; button: string };

/** The steps that leave a message of ours in Discord. */
const MESSAGE_STEPS: ReadonlySet<string> = new Set(["discord.send_message", "discord.edit_message", "discord.create_forum_post"]);

/** Whether a step puts a button with this name under its message; with "" any button. */
export function hasButton(node: Pick<WorkflowNode, "type" | "config">, name: string): boolean {
  return MESSAGE_STEPS.has(node.type) && storedButtons(node.config).some((button) => typeof button.name === "string" && (name === "" || sameButton(button.name, name)));
}

/**
 * What a run that starts waiting matches on, or null when what it waits for
 * can't happen to it: none of its messages with the button were sent, or "the
 * same person" is known on the other platform only. The engine then takes the
 * way of "Time ran out" at once.
 *
 * `outputs` are the values of the steps this run did. A press of a button
 * with the same name under another run's message, or another workflow's,
 * never moves this one on.
 */
export function waitMatchFor(
  settings: WaitSettings,
  run: { startedBy: NeutralEvent; definition: Pick<WorkflowDefinition, "nodes">; outputs: Record<string, Record<string, unknown>> },
): WaitMatch | null {
  // Left from another event: going live is about nobody.
  if (settings.event === LIVE_EVENT) return {};
  const inDiscord = settings.event === BUTTON_EVENT;
  const person = settings.who === "same" ? (inDiscord ? eventMember(run.startedBy) : eventPerson(run.startedBy)) : null;
  // Nobody at all (a schedule, an anonymous gifter) means anyone. Somebody without an account over there doesn't.
  if (settings.who === "same" && !person && eventActor(run.startedBy)) return null;
  const who = person ? { personId: person.id } : {};
  if (!inDiscord) return { ...who, ...(settings.command ? { command: settings.command } : {}) };

  const messageIds = run.definition.nodes
    .filter((node) => hasButton(node, settings.button))
    .map((node) => run.outputs[node.id]?.messageId)
    .filter((id): id is string => typeof id === "string" && id !== "");
  if (messageIds.length === 0) return null;
  return { ...who, messageIds: [...new Set(messageIds)], ...(settings.button ? { button: settings.button } : {}) };
}

export function waitMatches(match: WaitMatch, event: NeutralEvent): boolean {
  if (match.personId && eventActor(event)?.id !== match.personId) return false;
  if (event.type === BUTTON_EVENT) {
    if (!match.messageIds?.includes(event.data.messageId)) return false;
    if (match.button && !sameButton(match.button, event.data.button)) return false;
  }
  if (event.type === PHOTO_EVENT) return match.photoId === event.data.photoId;
  // Only events the run waits for get here, so a command next to another event is left from when the step waited for chat.
  if (match.command && event.type === "stream.chat_message") {
    const first = event.data.text.trim().split(/\s+/, 1)[0] ?? "";
    if (first.toLowerCase() !== match.command.toLowerCase()) return false;
  }
  return true;
}

/** The event types a workflow's "Wait for" steps wait for, for the trigger index (listens_to). */
export function waitTopics(definition: Pick<WorkflowDefinition, "nodes">): string[] {
  const topics = definition.nodes.flatMap((node) => {
    const event = node.type === "flow.wait_for" ? (node.config as { event?: unknown }).event : undefined;
    return typeof event === "string" ? [event] : [];
  });
  return [...new Set(topics)];
}

/** The values a "Wait for" step gives later steps when it happened (its outputs). For a photo: what the engine makes them from. */
export function waitValues(event: NeutralEvent): Record<string, string> {
  if (event.type === PHOTO_EVENT) return { key: event.data.key ?? "", problem: event.data.problem ?? "" };
  const actor = eventActor(event);
  const values = { name: actor?.name ?? "", id: actor?.id ?? "", text: eventText(event) };
  return event.type === BUTTON_EVENT ? { ...values, button: event.data.button } : values;
}
