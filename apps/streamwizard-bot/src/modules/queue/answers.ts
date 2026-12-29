import type { JoinedQueue, Player, WaitingViewer } from "@repo/supabase/queries/commands/viewer-queue";
import { nameList } from "@repo/workflows/lib/names";

/** What the bot says about the viewer queue. */

/** What one person did, and how it went. */
export type QueueUse = { name: string } & ({ did: "join"; result: JoinedQueue } | { did: "leave" });

/** How many people who are in already hear their place in one message. */
const PLACES = 5;
/** Longest list of names in one part, so all parts fit in a chat message. */
const NAMES_MAX = 150;

const waits = (count: number) => (count === 1 ? "1 person waits" : `${count} people wait`);
const mentions = (names: readonly string[]) => nameList(names.map((name) => `@${name}`), NAMES_MAX);

/**
 * One message for everybody who used !join or !leave in the last few seconds:
 * sixty people who join at once would fill the chat with answers. "" when
 * there is nothing to say. `join`: what they type, "!join".
 */
export function groupAnswer(uses: readonly QueueUse[], waiting: number, join: string): string {
  // The last thing somebody did is how it is now.
  const last = [...new Map(uses.map((use) => [use.name, use])).values()];
  const joins = last.flatMap((use) => (use.did === "join" ? [{ name: use.name, ...use.result }] : []));
  const by = (outcome: JoinedQueue["outcome"]) => joins.filter((use) => use.outcome === outcome);
  const names = (list: readonly { name: string }[]) => mentions(list.map(({ name }) => name));

  const parts: string[] = [];
  const joined = by("joined");
  if (joined.length === 1) parts.push(`${names(joined)} is in, number ${joined[0]!.place}`);
  if (joined.length > 1) parts.push(`${names(joined)} are in`, waits(waiting));
  const already = by("already").slice(0, PLACES);
  if (already.length > 0) parts.push(already.map(({ name, place }) => `@${name} is number ${place}`).join(", "));
  const left = last.filter((use) => use.did === "leave");
  if (left.length > 0) parts.push(`${names(left)} left the queue`);
  const nameless = by("needs_name");
  if (nameless.length > 0) parts.push(`${names(nameless)}: type ${join} and your name in the game`);
  if (by("full").length > 0) parts.push("The queue is full");
  if (by("closed").length > 0) parts.push("The queue is closed");
  return parts.join(" | ").slice(0, 500);
}

/** The answer to !queue. */
export function queueAnswer({ isOpen, perGame, waiting, playing, askerId, join }: { isOpen: boolean; perGame: number; waiting: readonly WaitingViewer[]; playing: readonly Player[]; askerId: string; join: string }): string {
  const parts: string[] = [];
  const own = waiting.find((viewer) => viewer.twitch_user_id === askerId);
  if (own) parts.push(`You're number ${own.place}`);
  if (waiting.length > 0) parts.push(`Next: ${nameList(waiting.slice(0, perGame).map(({ name }) => name), NAMES_MAX)}`, waits(waiting.length));
  else if (playing.length > 0) parts.push(`Playing now: ${nameList(playing.map(({ name }) => name), NAMES_MAX)}`, "Nobody waits");
  else if (isOpen) parts.push("Nobody waits");
  if (!isOpen) parts.push("The queue is closed");
  else if (!own) parts.push(`Type ${join} to play along`);
  return parts.join(" | ");
}
