import { TtlCache } from "@repo/ttl-cache";

// What a ticket started from, kept between the click that opened the form
// and the submit that creates the ticket: the message a "Create ticket from
// message" was run on, or the member a staff "Create ticket for user" is
// about. A modal's customId can't carry a message link (100 characters), so
// this sits in memory for a few minutes and the category picker and the form
// carry its id. Only the form made for a note can use it: a ticket started any
// other way has no id, so a form that was dismissed changes nothing after it.

const PENDING_TTL_MS = 15 * 60 * 1000;

/** What the id of a note about another member starts with, so it can be told when the note itself is gone. */
const FOR_MEMBER = "for-";

export interface PendingOpen {
  /** Link to the message the ticket is about. Stored on the ticket. */
  referencesMessageUrl?: string;
  /** The form's description starts with this. */
  description?: string;
  /** Whose ticket it becomes, when staff open it for someone. */
  onBehalfOfId?: string;
}

const pending = new TtlCache<PendingOpen>({ ttlMs: PENDING_TTL_MS });

/** Notes are only found by the person they were made for, in the same server. */
const key = (guildId: string, userId: string, id: string) => `${guildId}:${userId}:${id}`;

/** Keeps a note for the form `userId` is about to fill in. Returns its id. */
export function addPendingOpen(guildId: string, userId: string, value: PendingOpen): string {
  const id = `${value.onBehalfOfId ? FOR_MEMBER : ""}${crypto.randomUUID().slice(0, 8)}`;
  pending.set(key(guildId, userId, id), value);
  return id;
}

/** Null when it expired, was used, or the bot restarted since. */
export function getPendingOpen(guildId: string, userId: string, id: string): PendingOpen | null {
  return pending.get(key(guildId, userId, id)) ?? null;
}

/** The ticket is being made: its note can't be used again. */
export function dropPendingOpen(guildId: string, userId: string, id: string): void {
  pending.delete(key(guildId, userId, id));
}

/** Whether the ticket was for another member. Without its note nobody knows who, so it can't be opened. */
export const isForMember = (id: string): boolean => id.startsWith(FOR_MEMBER);
