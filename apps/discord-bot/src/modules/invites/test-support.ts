import type { InviteCrowd } from "@repo/supabase/queries/discord/servers/invites";
import type { DecidedJoin } from "./ledger";
import type { Link, Links } from "./link-uses";
import { createInviteTracker, type InviteTracker, type InviteTrackerDeps, type LinkList } from "./tracker";

// A Discord server and a clock to run whole evenings against the invite
// tracker in no time. It knows which link everybody really used.

export function randomFrom(seed: number) {
  let state = seed >>> 0;
  const next = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32;
  };
  return {
    next,
    between: (min: number, max: number): number => min + next() * (max - min),
    whole: (min: number, max: number): number => Math.floor(min + next() * (max - min + 1)),
    pick: <T>(from: readonly T[]): T => from[Math.floor(next() * from.length)]!,
    chance: (share: number): boolean => next() < share,
  };
}
export type Random = ReturnType<typeof randomFrom>;

/** Time that only moves when nothing is left to do. */
export class FakeClock {
  now = Date.parse("2027-03-01T18:00:00.000Z");
  private queue: { at: number; order: number; run: () => void }[] = [];
  private order = 0;

  at(at: number, run: () => void): void {
    const entry = { at: Math.max(at, this.now), order: this.order++, run };
    let low = 0;
    let high = this.queue.length;
    // Sorted with the next one last.
    while (low < high) {
      const middle = (low + high) >> 1;
      const other = this.queue[middle]!;
      if (other.at > entry.at || (other.at === entry.at && other.order > entry.order)) low = middle + 1;
      else high = middle;
    }
    this.queue.splice(low, 0, entry);
  }

  sleep = (ms: number): Promise<void> => new Promise((resolve) => this.at(this.now + ms, resolve));

  /** Lets everything happen that is due up to `until`; without it, until nothing is left. */
  async run(until = Infinity): Promise<void> {
    await settle();
    for (let next = this.queue.at(-1); next && next.at <= until; next = this.queue.at(-1)) {
      this.queue.pop();
      this.now = next.at;
      next.run();
      await settle();
    }
    if (until !== Infinity) this.now = until;
  }
}

/** Lets every promise that can go on do so. */
const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

export const GUILD = "100000000000000001";
const CHANNEL = "300000000000000001";
export const VANITY = "ourserver";

/** How long things take. `count`: until a use shows in the counts. `event`: until the bot hears of a join. */
export interface Delays {
  count: [number, number];
  event: [number, number];
  answer: [number, number];
}
/** Up to what decide.ts counts on. */
export const DELAYS: Delays = { count: [0, 900], event: [20, 900], answer: [80, 600] };

export class FakeServer {
  /** The link everybody really came through, per person, in the order they came in. */
  readonly truth = new Map<string, string | null>();
  /** What the bot saved. Two bots save the same join once: the first answer stays. */
  readonly saved: DecidedJoin[] = [];
  /** The crowds that were saved, with whose joins they are. */
  readonly crowds: (InviteCrowd & { people: string[] })[] = [];
  readonly left: { discordUserId: string; at: Date }[] = [];
  readonly lists: Links[] = [];
  readonly links = new Map<string, { source?: string }>();
  readonly gone: string[] = [];
  readonly access: boolean[] = [];
  readonly errors: unknown[] = [];
  /** Requests for the list. */
  asked = 0;
  on = true;
  allowed = true;
  connected = true;
  tellsLastUse = true;
  /** Answers with this instead, once per entry. */
  failures: unknown[] = [];
  savingFails = 0;
  savingCrowdFails = 0;
  tracker: InviteTracker;
  /** A second bot in the same server, as during a deploy. */
  otherTracker: InviteTracker | null = null;
  private readonly shown = new Map<string, Link>();
  /** Uses that Discord took, also when the count doesn't show it yet. */
  private readonly taken = new Map<string, number>();
  private people = 0;
  private readonly inCrowd = new Set<DecidedJoin>();

  constructor(
    readonly clock: FakeClock,
    readonly random: Random,
    readonly delays: Delays = DELAYS,
  ) {
    this.tracker = createInviteTracker(this.deps());
  }

  deps(): InviteTrackerDeps {
    return {
      isOn: async () => this.on,
      isConnected: () => this.connected,
      listLinks: () => this.answer(),
      tellsLastUse: () => this.tellsLastUse,
      showAccess: async (_guildId, canCount) => void this.access.push(canCount),
      saveList: async (_guildId, links) => void this.lists.push(links),
      saveLink: async (_guildId, link, source) => void this.links.set(link.code, { source }),
      linkGone: async (_guildId, code) => void this.gone.push(code),
      saveJoin: async (_guildId, join) => {
        if (this.savingFails-- > 0) throw new Error("The database is away");
        const known = this.saved.some((one) => one.discordUserId === join.discordUserId && +one.joinedAt === +join.joinedAt);
        if (!known) this.saved.push(join);
      },
      saveCrowd: async (_guildId, crowd) => {
        if (this.savingCrowdFails-- > 0) throw new Error("The database is away");
        this.saveCrowd(crowd);
      },
      saveLeave: async (_guildId, discordUserId, at) => void this.left.push({ discordUserId, at }),
      retryAfter: () => 0,
      onError: (error) => void this.errors.push(error),
      now: () => this.clock.now,
      sleep: this.clock.sleep,
    };
  }

  /**
   * As save_discord_invite_crowd() does it: every one of these joins is there and
   * in no crowd yet, or nothing is saved. One link for all of them is everybody's own.
   */
  private saveCrowd(crowd: InviteCrowd): void {
    const inLinks = [...crowd.links.values()].reduce((sum, people) => sum + people, 0);
    if (inLinks === 0 || inLinks > crowd.joinedAt.length) throw new Error(`${inLinks} people in links, and ${crowd.joinedAt.length} joined`);
    const moments = new Set(crowd.joinedAt.map(Number));
    const joins = this.saved.filter((join) => join.code === null && !this.inCrowd.has(join) && moments.has(+join.joinedAt));
    if (joins.length !== crowd.joinedAt.length) return;
    const [[code] = [null], ...others] = crowd.links;
    if (others.length === 0 && inLinks === joins.length) return joins.forEach((join) => (join.code = code));
    for (const join of joins) this.inCrowd.add(join);
    this.crowds.push({ ...crowd, people: joins.map((join) => join.discordUserId) });
  }

  private async answer(): Promise<LinkList> {
    this.asked++;
    if (!this.allowed) return "not_allowed";
    const took = this.random.between(...this.delays.answer);
    const read = took * this.random.next();
    await this.clock.sleep(read);
    const failure = this.failures.shift();
    if (failure) throw failure;
    const links = new Map([...this.shown].map(([code, link]) => [code, { ...link }]));
    await this.clock.sleep(took - read);
    return { links };
  }

  /** `told`: the bot gets the event, like it does with Manage Channels. */
  addLink(code: string, { maxUses = 0, uses = 0, seconds = 0, told = false, vanity = false } = {}): Link {
    const link: Link = {
      code,
      uses,
      channelId: vanity ? null : CHANNEL,
      inviterDiscordUserId: null,
      maxUses: vanity ? null : maxUses,
      createdAt: new Date(this.clock.now).toISOString(),
      expiresAt: seconds ? new Date(this.clock.now + seconds * 1000).toISOString() : null,
      ...(vanity && { vanity }),
    };
    // The count in `shown` goes up, and what the bot was told stays as it was.
    const asMade = { ...link };
    this.shown.set(code, link);
    this.taken.set(code, uses);
    if (seconds) this.clock.at(this.clock.now + seconds * 1000, () => this.shown.delete(code));
    if (told) this.tell((tracker) => tracker.linkMade(GUILD, asMade));
    return asMade;
  }

  /** Somebody deletes a link in Discord. */
  deleteLink(code: string, { told = true } = {}): void {
    if (!this.shown.delete(code)) return;
    this.taken.delete(code);
    if (told) this.tell((tracker) => tracker.linkDeleted(GUILD, code));
  }

  /** Discord tells every bot that is there now, each in its own time. */
  private tell(event: (tracker: InviteTracker) => void): void {
    for (const tracker of [this.tracker, this.otherTracker]) {
      if (tracker) this.clock.at(this.clock.now + this.random.between(...this.delays.event), () => event(tracker));
    }
  }

  has(code: string): boolean {
    const link = this.shown.get(code);
    return link !== undefined && (!link.maxUses || (this.taken.get(code) ?? 0) < link.maxUses);
  }

  /** Somebody comes in now, through this link or without one. */
  join(code: string | null, discordUserId = `p${++this.people}`): string {
    const joinedAt = new Date(this.clock.now);
    this.truth.set(discordUserId, code);
    this.tell((tracker) => void tracker.joined(GUILD, { discordUserId, joinedAt }));
    if (code !== null) {
      this.taken.set(code, (this.taken.get(code) ?? 0) + 1);
      this.clock.at(this.clock.now + this.random.between(...this.delays.count), () => this.count(code));
    }
    return discordUserId;
  }

  private count(code: string): void {
    const link = this.shown.get(code);
    if (!link) return;
    link.uses++;
    if (!link.maxUses || link.uses < link.maxUses) return;
    this.shown.delete(code);
    this.tell((tracker) => tracker.linkDeleted(GUILD, code));
  }

  /** How many people came through each link: really, and as the dashboard shows it. */
  numbers(): { really: Map<string, number>; shown: Map<string, number> } {
    const [really, shown] = [new Map<string, number>(), new Map<string, number>()];
    const add = (to: Map<string, number>, code: string | null, people: number) => code !== null && to.set(code, (to.get(code) ?? 0) + people);
    for (const code of this.truth.values()) add(really, code, 1);
    for (const { code } of this.saved) add(shown, code, 1);
    for (const { links } of this.crowds) for (const [code, people] of links) add(shown, code, people);
    return { really, shown };
  }

  score(): Score {
    const score = { joins: this.truth.size, right: 0, unknown: 0, wrong: 0, noLink: 0, missing: 0, counted: 0, miscounted: 0 };
    const answers = new Map(this.saved.map((join) => [join.discordUserId, join.code]));
    for (const [person, code] of this.truth) {
      const answer = answers.get(person);
      if (answer === undefined) score.missing++;
      else if (answer === null) score[code === null ? "noLink" : "unknown"]++;
      else if (answer === code) score.right++;
      else score.wrong++;
    }
    for (const { links, people } of this.crowds) {
      const codes = people.map((person) => this.truth.get(person));
      for (const [link, count] of links) {
        const really = codes.filter((code) => code === link).length;
        score.counted += Math.min(count, really);
        score.miscounted += Math.max(count - really, 0);
      }
    }
    return score;
  }
}

export interface Score {
  joins: number;
  /** The link they really came through. */
  right: number;
  /** They came through a link, and the bot doesn't know which. */
  unknown: number;
  wrong: number;
  /** They came in without a link, and the bot gave none. */
  noLink: number;
  missing: number;
  /** Out of `unknown`: they are in the number of the link they really came through. */
  counted: number;
  /** People in the number of a link they didn't come through. */
  miscounted: number;
}

export const addScores = (scores: readonly Score[]): Score => {
  const sum: Score = { joins: 0, right: 0, unknown: 0, wrong: 0, noLink: 0, missing: 0, counted: 0, miscounted: 0 };
  for (const score of scores) for (const key of Object.keys(sum) as (keyof Score)[]) sum[key] += score[key];
  return sum;
};
