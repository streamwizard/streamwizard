import { z } from "zod";
import { eventPerson, eventText } from "../events/person";
import type { WorkflowDefinition } from "../definition/schema";
import type { NeutralEvent, NeutralEventType } from "../events/types";

/**
 * "Wait for something to happen": what a run is waiting for (a follow, a chat
 * command, ...) and whether an event that just came in is it. The engine
 * keeps one workflow_waits row per waiting run; whoever claims it first (the
 * event or the timeout) moves the run on.
 */

/** Events a run can wait for, with how the step names them. */
export const WAITABLE_EVENTS = [
  { value: "stream.follow", label: "A follow" },
  { value: "stream.subscribe", label: "A sub or resub" },
  { value: "stream.gift_sub", label: "Gifted subs" },
  { value: "stream.cheer", label: "A cheer" },
  { value: "stream.redemption", label: "A channel point redemption" },
  { value: "stream.chat_message", label: "A chat message or command" },
  { value: "stream.raid", label: "A raid" },
] as const satisfies readonly { value: NeutralEventType; label: string }[];

export type WaitableEvent = (typeof WAITABLE_EVENTS)[number]["value"];

/** What a waiting run's row matches on (workflow_waits.match). */
export const WaitMatchSchema = z.object({
  /** Only this Twitch user (the trigger's person, for "the same person"). */
  personId: z.string().min(1).optional(),
  /** For chat: only a message starting with this command ("!yes"), any case. Says nothing about other events. */
  command: z.string().min(1).optional(),
});
export type WaitMatch = z.infer<typeof WaitMatchSchema>;

export function waitMatches(match: WaitMatch, event: NeutralEvent): boolean {
  if (match.personId && eventPerson(event)?.id !== match.personId) return false;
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

/** The values a "Wait for" step gives later steps when it happened (its outputs). */
export function waitValues(event: NeutralEvent): Record<string, string> {
  const person = eventPerson(event);
  return { name: person?.name ?? "", id: person?.id ?? "", text: eventText(event) };
}
