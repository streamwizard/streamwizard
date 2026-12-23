import { z } from "zod";
import { guidSchema } from "@repo/schemas/ids";

// Who else has a post open, as read from its Realtime channel, and the words
// for it. The channel itself is presence-channel.ts.

/** Someone who stopped typing this long ago only has the post open. */
export const TYPING_MS = 60_000;

/** More than ever work on one post: a channel with more in it is cut off here. */
const MAX_PEOPLE = 50;

export interface OtherPerson {
  /** Their account. The name that goes with it comes from the server. */
  id: string;
  editing: boolean;
}

export interface OthersHere {
  /** Nobody in here doesn't mean that nobody is there, unless `known`. */
  people: OtherPerson[];
  known: boolean;
}

export const NOT_KNOWN: OthersHere = { people: [], known: false };

/** The channel of a post. The policies on realtime.messages only know this form. */
export const presenceTopic = (contentId: string) => `cms-post:${contentId}`;

const tabSchema = z.object({ editing: z.boolean() });

/**
 * Everyone on the channel but `me`, whose own other tabs aren't other people.
 * Someone with two tabs is one person, who is editing when one of the two is.
 * `state` is what others sent: whatever doesn't look like this is left out.
 */
export function readOthers(state: Record<string, unknown[]>, me: string): OtherPerson[] {
  const people: OtherPerson[] = [];
  for (const [key, sent] of Object.entries(state)) {
    const id = guidSchema.safeParse(key).data?.toLowerCase();
    const tabs = sent.flatMap((tab) => tabSchema.safeParse(tab).data ?? []);
    if (!id || id === me || tabs.length === 0 || people.length === MAX_PEOPLE) continue;
    people.push({ id, editing: tabs.some((tab) => tab.editing) });
  }
  return people;
}

const names = (all: string[]) =>
  all.length <= 2 ? all.join(" and ") : `${all[0]} and ${all.length - 1} others`;

/** "Alex is editing". Whoever is editing goes first: they are who someone else has to know about. */
export function describeOthers(people: { name: string; editing: boolean }[]): string {
  const editing = people.filter((person) => person.editing);
  const one = (editing.length || people.length) === 1;
  if (editing.length > 0) return `${names(editing.map(({ name }) => name))} ${one ? "is" : "are"} editing`;
  return `${names(people.map(({ name }) => name))} ${one ? "has" : "have"} this open`;
}
