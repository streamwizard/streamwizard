import { DELAYS, type Delays, FakeClock, FakeServer, GUILD, randomFrom, type Score, VANITY } from "./test-support";
import { createInviteTracker } from "./tracker";

/** One evening in a made-up server. */
export interface Evening {
  minutes: number;
  /** Joins over the whole evening, on top of the rushes. */
  joins: number;
  /** How the joins are spread over the server's lasting links: the first gets the most. */
  links: number;
  vanity?: boolean;
  /** Share of joins without any link. */
  noLink?: number;
  /** Discord lists the server in its directory. */
  inDirectory?: boolean;
  /** Share of joins through a link that works once. */
  oneTime?: number;
  /** Links with a few uses that people delete again, unused ones too. */
  deleted?: number;
  /** The bot isn't told about links that are made and deleted. */
  deaf?: boolean;
  /** Many people at once: how many, in how many seconds, and how many of them through the first link or without one. */
  rushes?: { people: number; seconds: number; oneLink: number; noLink?: number }[];
  /** The bot is replaced in the middle of the last rush, and for a few seconds there are two. */
  deploy?: boolean;
  /** How often the tracker looks by itself, in minutes. */
  repairEvery?: number;
  delays?: Delays;
}

/** Runs one evening and says how often the bot was right. */
export async function runEvening(evening: Evening, seed: number): Promise<{ score: Score; asked: number; server: FakeServer }> {
  const random = randomFrom(seed);
  const clock = new FakeClock();
  const server = new FakeServer(clock, random, evening.delays ?? DELAYS);
  const start = clock.now;
  const end = start + evening.minutes * 60_000;
  const lasting = Array.from({ length: evening.links }, (_, index) => `link${index}`);
  for (const code of lasting) server.addLink(code, { uses: random.whole(0, 50) });
  if (evening.vanity) server.addLink(VANITY, { uses: 100, vanity: true });
  if (evening.vanity) lasting.splice(1, 0, VANITY);
  // As live-tracker.ts has it: a server in the directory takes people without a link all the time.
  if (evening.deaf || evening.inDirectory) server.tellsLastUse = false;
  const told = !evening.deaf;

  void server.tracker.refresh(GUILD);
  await clock.run(start + 5000);

  // The first link is the most used one, and so on.
  const popular = (): string => lasting.find(() => random.chance(0.55)) ?? random.pick(lasting);
  let made = 0;
  const joinSomehow = () => {
    if (random.chance(evening.noLink ?? 0)) return void server.join(null);
    if (!random.chance(evening.oneTime ?? 0)) return void server.join(popular());
    const code = `once${++made}`;
    server.addLink(code, { maxUses: 1, seconds: 3600, told });
    clock.at(clock.now + random.between(3000, 600_000), () => void server.join(server.has(code) ? code : null));
  };

  const during = (): number => random.between(start + 10_000, end);
  for (let index = 0; index < evening.joins; index++) clock.at(during(), joinSomehow);
  for (let index = 0; index < (evening.deleted ?? 0); index++) {
    clock.at(during(), () => {
      const code = `few${++made}`;
      server.addLink(code, { maxUses: random.pick([1, 1, 5, 10]), told });
      clock.at(clock.now + random.between(5000, 1_200_000), () => server.deleteLink(code, { told }));
    });
  }
  let lastRush = { from: start, seconds: 0 };
  for (const { people, seconds, oneLink, noLink = 0 } of evening.rushes ?? []) {
    const from = during();
    lastRush = { from, seconds };
    const code = () => (random.chance(noLink) ? null : random.chance(oneLink) ? lasting[0]! : popular());
    for (let index = 0; index < people; index++) clock.at(from + random.between(0, seconds * 1000), () => void server.join(code()));
  }
  if (evening.deploy) {
    const startsAt = lastRush.from + random.between(0, lastRush.seconds * 1000);
    clock.at(startsAt, () => {
      server.otherTracker = createInviteTracker(server.deps());
      void server.otherTracker.refresh(GUILD);
    });
    // Discord goes on telling the old one who joins until it is done.
    clock.at(startsAt + random.between(2000, 20_000), async () => {
      await server.tracker.stop();
      server.tracker = server.otherTracker!;
      server.otherTracker = null;
    });
  }
  const every = (evening.repairEvery ?? 10) * 60_000;
  for (let at = start + every; at < end; at += every) clock.at(at, () => void server.tracker.refresh(GUILD));

  await clock.run();
  return { score: server.score(), asked: server.asked, server };
}
