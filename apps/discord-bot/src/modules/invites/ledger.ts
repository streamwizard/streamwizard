import type { InviteCrowd } from "@repo/supabase/queries/discord/servers/invites";
import { COUNT_LATE_MS, decideJoins, EVENT_LATE_MS, type JoinDecision, type Look } from "./decide";
import { type Link, type Links, usesBetween } from "./link-uses";

/** Somebody who joined, as Discord told it. */
export interface Joiner {
  discordUserId: string;
  joinedAt: Date;
  /** They left before it was clear which link they came through. */
  leftAt?: Date;
}

/** A join with its answer: the link, or null for unknown. */
export interface DecidedJoin extends Joiner {
  code: string | null;
  /** How many people joined in the very same millisecond, this one included. */
  sameMoment: number;
}

/** What one look at Discord's list settled. */
export interface LookResult {
  decided: DecidedJoin[];
  /** The people of this look who are saved without a link, when it is clear how many of them came through one. */
  crowd: InviteCrowd | null;
  /** Links that weren't on the list before and that nobody told us about. */
  found: Link[];
  /** Fewer uses than joins, with nobody left to wait for: a count can still be behind. */
  short: boolean;
}

interface Waiting extends Joiner {
  arrivedAt: number;
  sameMoment: number;
  /** Written down as unknown because it took too long. They still count in the comparison. */
  written: boolean;
  /** They came in around the first list, so their use can be in it already. */
  aroundFirstList?: true;
}

/** When a link went off the list this long before a join reached us, it wasn't the one: its last use would have been later. */
const GONE_BEFORE_MS = EVENT_LATE_MS;

/**
 * What the bot knows about the links of one server, and who joined since the
 * last list that explained everybody. No Discord and no clock in here: the
 * times come in with what happened.
 */
export class InviteLedger {
  /** The last list from Discord, or null when there is nothing to compare with. */
  private links: Map<string, Link> | null = null;
  /** When that list was asked for. */
  private listedAt = 0;
  private looks: Look[] = [];
  private people: Waiting[] = [];
  /** Links Discord told us about, with when: newer than a list that was asked for before that. */
  private readonly madeAt = new Map<string, number>();
  private readonly deletedAt = new Map<string, number>();

  /** @param groupOf links that count as one, like the ones for temporary voice channels. */
  constructor(private readonly groupOf: (code: string) => string = (code) => code) {}

  /** How many looks were needed so far for the people who are waiting. */
  get looksTaken(): number {
    return this.looks.length;
  }

  get waiting(): boolean {
    return this.people.length > 0;
  }

  get known(): Links | null {
    return this.links;
  }

  join(joiner: Joiner, arrivedAt: number): void {
    if (this.people.length === 0) this.dropDeletedBefore(arrivedAt - GONE_BEFORE_MS);
    // Their joins reach us within a second, so the first one is still waiting here.
    const others = this.people.filter((one) => +one.joinedAt === +joiner.joinedAt && one.discordUserId !== joiner.discordUserId);
    for (const one of others) one.sameMoment++;
    this.people.push({ ...joiner, arrivedAt, sameMoment: others.length + 1, written: false });
  }

  /** True when this person is still waiting for an answer. Then their leave goes along with their join. */
  leave(discordUserId: string, at: Date): boolean {
    const joiner = this.people.filter((one) => one.discordUserId === discordUserId && !one.written && !one.leftAt).at(-1);
    if (joiner) joiner.leftAt = at;
    return joiner !== undefined;
  }

  linkMade(link: Link, at: number): void {
    // A list that has it already knows more.
    if (!this.links || this.links.has(link.code)) return;
    this.links.set(link.code, link);
    this.madeAt.set(link.code, at);
  }

  /** The link stays in the comparison for now: its last use can be what took it off the list. */
  linkDeleted(code: string, at: number): void {
    // Also of a link we don't know: that it was made can be told after this.
    if (this.links) this.deletedAt.set(code, at);
  }

  /** A new list from Discord. It becomes what the next one is compared with. */
  look(
    list: Links,
    { askedAt, answeredAt, tellsLastUse }: Pick<Look, "askedAt" | "answeredAt"> & { tellsLastUse: (channelId: string) => boolean },
  ): LookResult {
    const before = this.links;
    // Made while Discord was already answering: not on this list, and not gone.
    const newer = [...(before?.values() ?? [])].filter(
      (link) => !list.has(link.code) && (this.madeAt.get(link.code) ?? -Infinity) >= askedAt,
    );
    const after = new Map([...list, ...newer.map((link) => [link.code, link] as const)]);
    // A count never goes down. When this list is an older one, the next must not count the same use again.
    for (const [code, link] of after) {
      const known = before?.get(code)?.uses ?? 0;
      if (known > link.uses) after.set(code, { ...link, uses: known });
    }
    const listedAt = this.listedAt;
    this.links = after;
    this.listedAt = askedAt;
    for (const code of this.madeAt.keys()) if (list.has(code) || !after.has(code)) this.madeAt.delete(code);
    for (const code of this.deletedAt.keys()) if (!after.has(code)) this.deletedAt.delete(code);

    if (!before) return this.startFrom(askedAt);
    this.looks.push({ askedAt, answeredAt, ...usesBetween(before, after, { listedAt, answeredAt, tellsLastUse }) });
    return { ...this.settle(), found: [...list.values()].filter((link) => !before.has(link.code)) };
  }

  /** Gives up on whoever waits since before `at`: their link is unknown. */
  overdue(at: number): DecidedJoin[] {
    const late = this.people.filter((one) => !one.written && one.arrivedAt < at);
    for (const one of late) one.written = true;
    return late.map((one) => decided(one, null));
  }

  /** Forgets the counts: Discord's events have a gap, or the bot may not see them. Everybody who waits is unknown. */
  reset(): DecidedJoin[] {
    const unknown = this.overdue(Infinity);
    this.links = null;
    this.looks = [];
    this.people = [];
    this.madeAt.clear();
    this.deletedAt.clear();
    return unknown;
  }

  /**
   * The first list. Whoever joined before it can't be explained. The use of
   * somebody who only just came in may be in it or not, so they stay in the
   * comparison until a list has it for certain.
   */
  private startFrom(askedAt: number): LookResult {
    const unknown = this.overdue(Infinity);
    this.people = this.people.filter((one) => one.arrivedAt > askedAt - COUNT_LATE_MS);
    for (const one of this.people) one.aroundFirstList = true;
    return { decided: unknown, crowd: null, found: [], short: false };
  }

  private settle(): Omit<LookResult, "found"> {
    const last = this.looks.at(-1)!;
    const inTime = this.people.filter((one) => one.arrivedAt <= last.answeredAt + EVENT_LATE_MS);
    // Somebody whose use may not show any more makes one join too many. A limited
    // link that was deleted by hand would fill that gap, so then only counts say something.
    const onlyCounts = inTime.some((one) => one.aroundFirstList);
    const decision = decideJoins(
      onlyCounts ? this.looks.map((look) => ({ ...look, usedUp: new Map() })) : this.looks,
      inTime.map((one) => one.arrivedAt),
      this.groupOf,
    );
    if (!decision.settled) return { decided: [], crowd: null, short: false };

    const seen = this.looks.reduce((sum, look) => sum + [...look.seen.values()].reduce((uses, count) => uses + count, 0), 0);
    this.looks = [];
    this.people = this.people.filter((one) => !inTime.includes(one));
    return {
      decided: inTime.flatMap((one, index) => (one.written ? [] : [decided(one, decision.codes[index] ?? null)])),
      crowd: crowdOf(inTime, decision),
      short: !decision.explained && seen < inTime.length,
    };
  }

  private dropDeletedBefore(at: number): void {
    for (const [code, deletedAt] of this.deletedAt) {
      if (deletedAt > at) continue;
      this.links?.delete(code);
      this.deletedAt.delete(code);
      this.madeAt.delete(code);
    }
  }
}

function crowdOf(people: readonly Waiting[], { codes, crowd }: Extract<JoinDecision, { settled: true }>): InviteCrowd | null {
  const links = new Map(crowd);
  const joinedAt: Date[] = [];
  people.forEach((one, index) => {
    const code = codes[index] ?? null;
    if (code !== null && !one.written) return;
    joinedAt.push(one.joinedAt);
    // Their link is clear by now, but they are saved without it.
    if (code !== null) links.set(code, (links.get(code) ?? 0) + 1);
  });
  return links.size > 0 ? { joinedAt, links } : null;
}

const decided = ({ discordUserId, joinedAt, leftAt, sameMoment }: Waiting, code: string | null): DecidedJoin => ({
  discordUserId,
  joinedAt,
  ...(leftAt && { leftAt }),
  code,
  sameMoment,
});
