import { describe, expect, it } from "bun:test";
import { COUNT_LATE_MS, decideJoins, EVENT_LATE_MS, type Look } from "./decide";
import { randomFrom, type Random } from "./test-support";

const uses = (counts: Record<string, number> = {}) => new Map(Object.entries(counts));
const look = (askedAt: number, seen: Record<string, number>, usedUp: Record<string, number> = {}): Look => ({
  askedAt,
  answeredAt: askedAt + 200,
  seen: uses(seen),
  usedUp: uses(usedUp),
});
const codes = (looks: Look[], arrivals: number[], groupOf?: (code: string) => string) => {
  const decision = decideJoins(looks, arrivals, groupOf);
  return decision.settled ? decision.codes : "look again";
};

describe("decideJoins", () => {
  it("knows the link when one link explains everybody", () => {
    expect(codes([look(1000, { bio: 1 })], [0])).toEqual(["bio"]);
    expect(codes([look(1000, { bio: 3 })], [0, 0, 10])).toEqual(["bio", "bio", "bio"]);
  });

  it("doesn't guess between people who came through two links at once", () => {
    expect(codes([look(1000, { bio: 2, panel: 1 })], [0, 0, 0])).toEqual([null, null, null]);
  });

  const crowd = (looks: Look[], arrivals: number[], groupOf?: (code: string) => string) => {
    const decision = decideJoins(looks, arrivals, groupOf);
    return decision.settled && Object.fromEntries(decision.crowd);
  };

  it("says how many people each link brought in when it can't say who used which", () => {
    expect(crowd([look(1000, { bio: 2, panel: 1 })], [0, 0, 0])).toEqual({ bio: 2, panel: 1 });
    expect(crowd([look(1000, { bio: 1 }, { once: 1 })], [0, 0])).toEqual({ bio: 1, once: 1 });
    // The first person's link is known, so it is only about the other two.
    expect(crowd([look(1000, { bio: 1 }), look(3000, { bio: 1, panel: 1 })], [0, 1800, 1900])).toEqual({ bio: 1, panel: 1 });
    // One line for all links of a group, whichever look they are in.
    const together = (code: string) => (code.startsWith("voice") ? "voice" : code);
    expect(crowd([look(1000, { voiceA: 1, voiceB: 1, bio: 1 })], [0, 0, 0], together)).toEqual({ voiceA: 2, bio: 1 });
    // Nothing to add when everybody's link is known.
    expect(crowd([look(1000, { bio: 3 })], [0, 0, 10])).toEqual({});
  });

  it("says how many at least when some of them came in without a link", () => {
    expect(crowd([look(2000, { bio: 2, panel: 1 })], [0, 0, 0, 0])).toEqual({ bio: 2, panel: 1 });
    expect(crowd([look(1000, { bio: 2 }), look(3000, { bio: 1, panel: 1 })], [0, 0, 0, 1800, 1900, 1900])).toEqual({ bio: 3, panel: 1 });
    const together = (code: string) => (code.startsWith("voice") ? "voice" : code);
    expect(crowd([look(2000, { voiceA: 1, voiceB: 1 })], [0, 0, 0], together)).toEqual({ voiceA: 2 });
    // A link that is gone is no certain use: it can have been deleted by hand.
    expect(crowd([look(2000, { bio: 1 }, { five: 5 })], [0, 0, 0])).toEqual({ bio: 1 });
    expect(crowd([look(2000, {})], [0, 0])).toEqual({});
    // More uses than people: some of them are of somebody we don't know about.
    expect(crowd([look(2000, { bio: 2, panel: 1 })], [0, 0])).toEqual({});
  });

  it("doesn't know the link of somebody who came in without one", () => {
    expect(codes([look(1000, {})], [0])).toEqual([null]);
    // One of these two had a link, but which one?
    expect(codes([look(2000, { bio: 1 })], [0, 500])).toEqual([null, null]);
  });

  it("doesn't give a use to somebody when there are more uses than people", () => {
    expect(codes([look(1000, { bio: 2 })], [0])).toEqual([null]);
  });

  it("looks again while somebody's use may still come", () => {
    expect(codes([look(1000, { bio: 1 })], [0, 900])).toBe("look again");
    expect(codes([look(1000, {})], [900])).toBe("look again");
  });

  it("tells people apart by the look their use showed up in", () => {
    const looks = [look(1000, { bio: 1 }), look(3000, { panel: 1 })];
    // The second one came in before the first answer, but the use in there is the first one's.
    expect(codes(looks, [0, 1100])).toEqual(["bio", "panel"]);
    expect(codes(looks, [0, 1500])).toEqual(["bio", "panel"]);
  });

  it("works its way through a row of looks", () => {
    const looks = [look(1000, { bio: 1 }), look(3000, { panel: 2 }), look(5000, { bio: 1, panel: 1 })];
    expect(codes(looks, [0, 1000, 1500, 3100, 3150])).toEqual(["bio", "panel", "panel", null, null]);
  });

  it("counts a link that is gone when its last use explains the joins", () => {
    expect(codes([look(1000, {}, { once: 1 })], [0])).toEqual(["once"]);
    expect(codes([look(1000, { bio: 1 }, { once: 1 })], [0, 0])).toEqual([null, null]);
  });

  it("leaves a link that is gone out of it when the counts already explain everybody", () => {
    expect(codes([look(1000, { bio: 1 }, { once: 1 })], [0])).toEqual(["bio"]);
  });

  it("doesn't take a link that is gone while the count of another one can still be behind", () => {
    const deletedByHand = look(500, {}, { once: 1 });
    expect(codes([deletedByHand], [0])).toBe("look again");
    expect(codes([deletedByHand, look(2000, { bio: 1 })], [0])).toEqual(["bio"]);
  });

  it("doesn't choose between two links that are gone", () => {
    expect(codes([look(1000, {}, { once: 1, twice: 1 })], [0])).toEqual([null]);
    expect(codes([look(1000, {}, { ten: 10 })], [0])).toEqual([null]);
  });

  it("answers with a link of the group when several links count as one", () => {
    const together = (code: string) => (code.startsWith("voice") ? "voice" : code);
    const answer = codes([look(1000, {}, { voiceA: 1, voiceB: 1 })], [0, 0], together);
    expect(answer).toEqual(["voiceA", "voiceA"]);
    expect(codes([look(1000, { bio: 1 }, { voiceA: 1 })], [0, 0], together)).toEqual([null, null]);
  });
});

describe("decideJoins against every way it can have been", () => {
  interface World {
    looks: Look[];
    arrivals: number[];
    truth: (string | null)[];
  }

  /** A few people in a few seconds, with every delay at its worst now and then. */
  function makeWorld(random: Random): World {
    const looks = Array.from({ length: random.whole(1, 4) }, () => 0).reduce<Look[]>((made) => {
      const askedAt = (made.at(-1)?.answeredAt ?? 0) + random.between(300, 3000);
      return [...made, { askedAt, answeredAt: askedAt + random.between(50, 800), seen: new Map(), usedUp: new Map() }];
    }, []);
    const end = looks.at(-1)!.answeredAt + EVENT_LATE_MS;
    const people = Array.from({ length: random.whole(1, 6) }, () => {
      const code = random.chance(0.1) ? null : random.pick(["a", "a", "b", "c"]);
      const arrivedAt = random.between(0, end);
      const countedAt = arrivedAt + random.between(-EVENT_LATE_MS, COUNT_LATE_MS);
      return { code, arrivedAt, countedAt };
    }).sort((one, other) => one.arrivedAt - other.arrivedAt);
    for (const { code, countedAt } of people) {
      // Discord read the counts somewhere between the question and the answer.
      const seenIn = looks.find((one) => countedAt <= (one.askedAt + one.answeredAt) / 2);
      if (code && seenIn && countedAt > 0) seenIn.seen.set(code, (seenIn.seen.get(code) ?? 0) + 1);
    }
    return { looks, arrivals: people.map((one) => one.arrivedAt), truth: people.map((one) => one.code) };
  }

  /** For each person every link they can have come through, given that everybody used one. */
  function possibleCodes({ looks, arrivals }: World): Set<string>[] {
    const left = looks.map((one) => new Map(one.seen));
    const possible = arrivals.map(() => new Set<string>());
    const chosen: string[] = [];
    const next = (person: number): void => {
      if (person === arrivals.length) return void chosen.forEach((code, index) => possible[index]!.add(code));
      const at = arrivals[person]!;
      const by = looks.findIndex((one) => one.askedAt >= at + COUNT_LATE_MS);
      for (let index = 0; index <= (by === -1 ? looks.length - 1 : by); index++) {
        if (looks[index]!.answeredAt + EVENT_LATE_MS < at) continue;
        for (const [code, count] of left[index]!) {
          if (count === 0) continue;
          left[index]!.set(code, count - 1);
          chosen[person] = code;
          next(person + 1);
          left[index]!.set(code, count);
        }
      }
    };
    next(0);
    return possible;
  }

  it("never names a link or a number that isn't so, and rarely misses a link that is certain", () => {
    const random = randomFrom(20270301);
    const throughLink = (codes: (string | null)[]) =>
      new Map(["a", "b", "c"].map((code) => [code, codes.filter((one) => one === code).length] as const).filter(([, people]) => people > 0));
    let named = 0;
    let certain = 0;
    let [atLeast, usedOne] = [0, 0];
    for (let round = 0; round < 20_000; round++) {
      const world = makeWorld(random);
      const decision = decideJoins(world.looks, world.arrivals);
      if (!decision.settled) continue;
      decision.codes.forEach((code, person) => {
        if (code === null) return;
        named++;
        if (code !== world.truth[person]) throw new Error(`Named ${code} for ${world.truth[person]}: ${JSON.stringify(world.arrivals)}`);
      });
      if (!decision.explained) {
        expect(decision.codes.every((code) => code === null)).toBe(true);
        const really = throughLink(world.truth);
        for (const [code, people] of decision.crowd) {
          expect(people).toBeLessThanOrEqual(really.get(code) ?? 0);
          atLeast += people;
        }
        usedOne += world.truth.filter((code) => code !== null).length;
        continue;
      }
      expect(decision.crowd).toEqual(throughLink(world.truth.filter((_code, person) => decision.codes[person] === null)));
      possibleCodes(world).forEach((possible, person) => {
        const code = decision.codes[person]!;
        if (code !== null) expect([...possible]).toEqual([code]);
        if (possible.size === 1) certain++;
      });
    }
    expect(named).toBeGreaterThan(5000);
    expect(named / certain).toBeGreaterThan(0.99);
    // The others were in the count already when the first look began.
    expect(atLeast / usedOne).toBeGreaterThan(0.8);
  });
});
