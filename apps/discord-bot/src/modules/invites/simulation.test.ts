import { describe, expect, it, setDefaultTimeout } from "bun:test";
import { type Evening, runEvening } from "./test-evening";
import { addScores, type Delays } from "./test-support";

// Whole evenings with hundreds of people: on a slow machine one takes over 5 seconds.
setDefaultTimeout(30_000);

// Whole evenings in made-up servers, where the test knows which link everybody
// used. "Unknown" is fine within reason, a wrong link or a wrong number isn't.
// The one that is left is too rare to be in here: somebody deletes a limited
// link by hand in the same seconds that somebody else joins without a link.

const EVENINGS = 40;

async function run(evening: Evening) {
  const runs: Awaited<ReturnType<typeof runEvening>>[] = [];
  for (let seed = 1; seed <= EVENINGS; seed++) runs.push(await runEvening(evening, seed * 104_729));
  const score = addScores(runs.map((one) => one.score));
  return {
    score,
    certain: score.right / (score.joins - score.noLink),
    /** Also who is only in the number of their link. */
    counted: (score.right + score.counted) / (score.joins - score.noLink),
    numbers: runs.map((one) => one.server.numbers()),
    asked: runs.reduce((sum, one) => sum + one.asked, 0) / EVENINGS,
    errors: runs.flatMap((one) => one.server.errors),
  };
}

describe("evenings in a server", () => {
  const evenings: [string, Evening, number][] = [
    ["a normal one", { minutes: 180, joins: 60, links: 6, vanity: true, oneTime: 0.1, deleted: 4, noLink: 0.01 }, 0.97],
    ["a busy one", { minutes: 180, joins: 300, links: 8, vanity: true, oneTime: 0.05, deleted: 6, noLink: 0.01 }, 0.9],
    ["a shoutout", { minutes: 60, joins: 20, links: 5, rushes: [{ people: 80, seconds: 240, oneLink: 0.95 }] }, 0.9],
    ["links that work once", { minutes: 120, joins: 60, links: 2, oneTime: 0.9 }, 0.94],
    ["a server in Discord's directory", { minutes: 180, joins: 60, links: 5, noLink: 0.3, inDirectory: true, oneTime: 0.1, deleted: 5 }, 0.8],
    ["without Manage Channels", { minutes: 180, joins: 60, links: 5, oneTime: 0.2, deleted: 5, noLink: 0.02, deaf: true }, 0.7],
  ];

  it.each(evenings)("%s: no wrong link, and most of them known", async (_name, evening, atLeast) => {
    const { score, certain, errors } = await run(evening);
    expect(score).toMatchObject({ wrong: 0, miscounted: 0, missing: 0 });
    expect(certain).toBeGreaterThan(atLeast);
    expect(errors).toEqual([]);
  });

  it("knows a raid through one link, for a few requests", async () => {
    const { score, certain, asked } = await run({ minutes: 20, joins: 5, links: 5, rushes: [{ people: 500, seconds: 20, oneLink: 1 }] });
    expect(score).toMatchObject({ wrong: 0, miscounted: 0, missing: 0 });
    expect(certain).toBeGreaterThan(0.98);
    expect(asked).toBeLessThan(25);
  });

  it("knows how many people each link brought in during a raid through several links, and guesses nobody's", async () => {
    const { score, certain, numbers, asked } = await run({ minutes: 20, joins: 5, links: 5, rushes: [{ people: 500, seconds: 60, oneLink: 0.3 }] });
    expect(score).toMatchObject({ wrong: 0, miscounted: 0, missing: 0 });
    expect(certain).toBeLessThan(0.2);
    for (const { really, shown } of numbers) expect(shown).toEqual(really);
    expect(asked).toBeLessThan(40);
  });

  it("puts the right link on top after a raid and a shoutout, whatever else goes on", async () => {
    const rushes = [
      { people: 200, seconds: 60, oneLink: 0.2 },
      { people: 60, seconds: 120, oneLink: 0.6 },
    ];
    const { score, counted, numbers } = await run({ minutes: 120, joins: 60, links: 6, vanity: true, oneTime: 0.1, deleted: 4, rushes });
    expect(score).toMatchObject({ wrong: 0, miscounted: 0, missing: 0 });
    expect(counted).toBeGreaterThan(0.95);
    const best = (links: Map<string, number>) => [...links].filter(([, people]) => people === Math.max(...links.values())).map(([code]) => code);
    for (const { really, shown } of numbers) expect(best(really)).toEqual(expect.arrayContaining(best(shown)));
  });

  it("knows them just as well when some of the raid came in without a link", async () => {
    const { score, numbers } = await run({ minutes: 20, joins: 5, links: 5, rushes: [{ people: 200, seconds: 20, oneLink: 0.5, noLink: 0.1 }] });
    expect(score).toMatchObject({ wrong: 0, miscounted: 0, missing: 0 });
    for (const { really, shown } of numbers) expect(shown).toEqual(really);
  });

  it("counts nobody twice when the bot is replaced in the middle of a raid", async () => {
    const { score, counted } = await run({ minutes: 20, joins: 5, links: 5, deploy: true, rushes: [{ people: 300, seconds: 60, oneLink: 0.4 }] });
    expect(score).toMatchObject({ wrong: 0, miscounted: 0, missing: 0 });
    expect(counted).toBeGreaterThan(0.4);
  });

  it("is rarely wrong, not never, when Discord is slower than counted on", async () => {
    const delays: Delays = { count: [0, 5000], event: [20, 5000], answer: [80, 3000] };
    const { score } = await run({ minutes: 180, joins: 60, links: 6, noLink: 0.05, oneTime: 0.1, delays });
    expect(score.missing).toBe(0);
    expect((score.wrong + score.miscounted) / score.joins).toBeLessThan(0.01);
  });
});
