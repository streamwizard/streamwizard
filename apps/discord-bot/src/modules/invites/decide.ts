import type { LinkUses } from "./link-uses";

// Which link brought somebody in. Discord doesn't say it with the join, so all
// there is to go by are the use counts of the links before and after.
//
// Two things are assumed, both about how quickly Discord tells us something:
// a use is counted at most COUNT_LATE_MS after its join event reached us, and
// a join event reaches us at most EVENT_LATE_MS after the count shows it.
// Given that, an answer other than "unknown" is a proof, with one exception
// that LinkUses.usedUp explains. People also join without any link (server
// discovery, an app that adds them), so "one link went up and one person came
// in" is only an answer when no other join is around that moment.

export const COUNT_LATE_MS = 1000;
export const EVENT_LATE_MS = 1000;

/** One look at the server's links: when we asked, when the answer was there, and what went up since the look before. */
export interface Look extends LinkUses {
  askedAt: number;
  answeredAt: number;
}

export type JoinDecision =
  /** Not to say yet: look again. */
  | { settled: false }
  /** Per person the link, or null for unknown. `explained`: every join has a use and the other way round. */
  | ({ settled: true; explained: boolean } & Answers);

interface Answers {
  codes: (string | null)[];
  /**
   * How many of the people with null each link brought in, with one link for a
   * whole group. As certain as the links in `codes`: only who used which isn't.
   * Not explained: the least it can be, and nobody knows it of the others.
   */
  crowd: ReadonlyMap<string, number>;
}

interface Candidate {
  /** Their use isn't in this look yet (0: the starting point). */
  after: number;
  /** Their use is in this look for certain. */
  by: number;
}

/** The uses of one group of links in one look. */
interface Slot {
  group: string;
  code: string;
  left: number;
}

const total = (uses: ReadonlyMap<string, number>): number => [...uses.values()].reduce((sum, count) => sum + count, 0);

/**
 * Decides for everybody who joined since the starting point of the first look.
 *
 * `arrivals` is when each join event reached us. Leave out the ones that came
 * later than EVENT_LATE_MS after the last answer: they belong to the next look.
 * `groupOf` puts links together that count as one: for those it doesn't matter
 * which of them it was, and the answer is any link of the group.
 */
export function decideJoins(
  looks: readonly Look[],
  arrivals: readonly number[],
  groupOf: (code: string) => string = (code) => code,
): JoinDecision {
  const last = looks.at(-1);
  if (!last) return { settled: false };

  const seen = looks.reduce((sum, look) => sum + total(look.seen), 0);
  const usedUp = looks.reduce((sum, look) => sum + total(look.usedUp), 0);
  // Nobody joins twice at once, so there are never more uses than joins. When
  // the counts alone explain everybody, a missing link was deleted by hand.
  if (seen === arrivals.length) return { settled: true, explained: true, ...matchUp(looks, arrivals, groupOf, false) };

  // Before a missing link can be the answer, too: it can be deleted by hand
  // while the count of somebody's real link is still behind.
  const countMayFollow = arrivals.some((at) => at > last.askedAt - COUNT_LATE_MS);
  if (countMayFollow) return { settled: false };
  if (seen + usedUp === arrivals.length) return { settled: true, explained: true, ...matchUp(looks, arrivals, groupOf, true) };
  // Somebody came in without a link, or through one that is gone. Every use we saw
  // is of one of these people all the same, unless there are more uses than people.
  const crowd = seen < arrivals.length ? looks.flatMap((look) => slotsOf(look, groupOf, false)) : [];
  return { settled: true, explained: false, codes: arrivals.map(() => null), crowd: usesPerLink(mergeByGroup(crowd)) };
}

const usesPerLink = (slots: ReadonlyMap<string, Slot>): Map<string, number> =>
  new Map([...slots.values()].filter((slot) => slot.left > 0).map((slot) => [slot.code, slot.left]));

/** Everybody has exactly one use somewhere in these looks. Works out where, as far as that is certain. */
function matchUp(
  looks: readonly Look[],
  arrivals: readonly number[],
  groupOf: (code: string) => string,
  withUsedUp: boolean,
): Answers {
  const slots = looks.map((look) => slotsOf(look, groupOf, withUsedUp));
  const people = arrivals.map((at): Candidate => {
    const by = looks.findIndex((look) => look.askedAt >= at + COUNT_LATE_MS);
    return {
      after: looks.filter((look) => look.answeredAt + EVENT_LATE_MS < at).length,
      by: by === -1 ? looks.length : by + 1,
    };
  });
  narrowDown(people, slots);

  /** The uses per group that nobody is matched with. */
  const unmatched = mergeByGroup(slots.flat());
  const codes = people.map((): string | null => null);
  const open = new Set(people.keys());
  for (let found = true; found; ) {
    found = false;
    for (const index of open) {
      const person = people[index]!;
      const options = slots.slice(person.after, person.by).flat().filter((slot) => slot.left > 0 && unmatched.get(slot.group)!.left > 0);
      const [first, ...others] = options;
      if (!first || others.some((slot) => slot.group !== first.group)) continue;
      codes[index] = first.code;
      unmatched.get(first.group)!.left--;
      open.delete(index);
      // Only with one option left is it clear which use was theirs.
      if (others.length === 0) {
        first.left--;
        found = true;
      }
    }
  }
  return { codes, crowd: usesPerLink(unmatched) };
}

function slotsOf(look: Look, groupOf: (code: string) => string, withUsedUp: boolean): Slot[] {
  const uses = withUsedUp ? [...look.seen, ...look.usedUp] : [...look.seen];
  return [...mergeByGroup(uses.map(([code, left]) => ({ group: groupOf(code), code, left }))).values()];
}

function mergeByGroup(slots: readonly Slot[]): Map<string, Slot> {
  const byGroup = new Map<string, Slot>();
  for (const slot of slots) {
    const known = byGroup.get(slot.group);
    if (known) known.left += slot.left;
    else byGroup.set(slot.group, { ...slot });
  }
  return byGroup;
}

/**
 * When the uses up to a look are exactly the people who must be in it, nobody
 * else is. And when everybody who can be in it is needed to get to that number,
 * all of them are. Each finding can lead to the next one.
 */
function narrowDown(people: Candidate[], slots: readonly Slot[][]): void {
  const usesUpTo: number[] = [0];
  for (const look of slots) usesUpTo.push(usesUpTo.at(-1)! + look.reduce((sum, slot) => sum + slot.left, 0));

  for (let changed = true; changed; ) {
    changed = false;
    for (let look = 1; look < slots.length; look++) {
      const certain = people.filter((person) => person.by <= look).length;
      const possible = people.filter((person) => person.after < look).length;
      for (const person of people) {
        if (certain === usesUpTo[look] && person.by > look && person.after < look) {
          person.after = look;
          changed = true;
        } else if (possible === usesUpTo[look] && person.after < look && person.by > look) {
          person.by = look;
          changed = true;
        }
      }
    }
  }
}
