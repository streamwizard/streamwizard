import { describe, expect, test } from "bun:test";
import type { Assignment, Pack, PacksStore, RotationState } from "./packs-store";
import { createRewardsService } from "./rewards";
import type { PlayerLink } from "./rewards-store";
import { createRotationService, loadLive, pickPacks, type RotationEvent } from "./rotation";
import { CONFIG, fakeTwitch, GUEST, JOCHEM, memoryStore } from "./test-fakes";

const MIN = 60_000;

const THIRD: PlayerLink = {
  ...GUEST,
  userId: "6a1f3f8e-6a33-4c55-9d1b-1c3c0f4b2a11",
  playerUuid: "0b9c5d0e-58a4-4f4e-8f55-5c1bcbcf2f01",
  playerName: "Dinnerbone",
  twitchUserId: "200000003",
  twitchLogin: "third",
};

/** A small seeded random, so the picks are the same every run. */
function seeded(seed: number) {
  return () => {
    seed = (seed * 1664525 + 1013904223) % 2 ** 32;
    return seed / 2 ** 32;
  };
}

async function setup(links: PlayerLink[] = [JOCHEM, GUEST, THIRD], seed = 7) {
  let now = Date.parse("2026-11-13T20:00:00Z");
  const { store, rows } = memoryStore(links);
  const twitch = fakeTwitch();

  const packs: Pack[] = [];
  let state: RotationState = { serverId: "smp", running: false, packId: null, startedAt: null };
  const assignments = new Map<string, Assignment>();
  let n = 0;
  const packsStore: PacksStore = {
    listPacks: async () => [...packs].sort((a, b) => a.position - b.position),
    savePack: async (_s, id, p) => {
      const existing = packs.find((x) => x.id === id);
      if (existing) Object.assign(existing, p);
      else packs.push({ id: id ?? `p${++n}`, position: packs.length, ...p });
      return id ?? `p${n}`;
    },
    deletePack: async (_s, id) => {
      packs.splice(packs.findIndex((p) => p.id === id), 1);
      // ON DELETE SET NULL
      for (const a of assignments.values()) if (a.packId === id) a.packId = null;
    },
    setPositions: async (_s, list) => list.forEach((id, i) => (packs.find((p) => p.id === id)!.position = i)),
    rotation: async () => state,
    runningRotations: async () => (state.running ? [state] : []),
    setRotation: async (_s, next) => {
      state = { ...state, ...next };
    },
    assignments: async () => [...assignments.values()].map((a) => ({ ...a })),
    setAssignments: async (_s, list) => list.forEach((a) => assignments.set(a.userId, { ...a })),
  };

  const rewards = createRewardsService({ store, twitch: twitch.api, log: () => {}, live: (s) => loadLive(packsStore, s) });
  const ids: Record<string, string> = {};
  for (const title of ["nova", "storm", "launch", "crate", "mimic", "minion", "manual"]) ids[title] = (await rewards.save("smp", null, { ...CONFIG, title })).reward.id;
  await rewards.setRotation("smp", ids.manual!, true);
  twitch.calls.length = 0;

  const announced: string[] = [];
  const events: RotationEvent[] = [];
  const rotation = createRotationService({
    packs: packsStore,
    rewards,
    rewardsStore: store,
    announcer: (channel) => ({ sendAnnouncement: async (message: string) => void announced.push(`${channel}: ${message}`) }),
    now: () => now,
    log: () => {},
    random: seeded(seed),
  });
  rotation.listen((e) => events.push(e));
  /** What a channel's viewers can redeem right now. */
  const liveOn = (link: PlayerLink) => [...twitch.live.values()].filter((r) => r.channel === link.twitchUserId && r.is_enabled).map((r) => r.title).sort();
  const packOf = (link: PlayerLink) => packs.find((p) => p.id === assignments.get(link.userId)?.packId) ?? null;
  const titlesOf = (p: Pack | null) => (p ? p.rewardIds.map((id) => Object.entries(ids).find(([, v]) => v === id)![0]) : []);
  const pack = (name: string, minutes: number, titles: string[]) => rotation.savePack("smp", null, { name, duration_minutes: minutes, reward_ids: titles.map((t) => ids[t]) });
  return { rotation, rewards, rows, ids, twitch, events, announced, liveOn, packOf, titlesOf, pack, assignments, state: () => state, advance: (ms: number) => (now += ms) };
}

async function fivePacks(t: Awaited<ReturnType<typeof setup>>) {
  await t.pack("P1", 20, ["nova"]);
  await t.pack("P2", 20, ["storm"]);
  await t.pack("P3", 20, ["launch"]);
  await t.pack("P4", 20, ["crate"]);
  await t.pack("P5", 20, ["mimic", "minion"]);
}

describe("reward pack rotation, per streamer", () => {
  test("every streamer gets their own pack, and only its rewards are live on their channel", async () => {
    const t = await setup();
    await fivePacks(t);
    const started = await t.rotation.start("smp");

    const mine = [JOCHEM, GUEST, THIRD].map((l) => t.packOf(l)!.id);
    expect(new Set(mine).size).toBe(3);
    for (const link of [JOCHEM, GUEST, THIRD]) {
      expect(t.liveOn(link)).toEqual(["manual", ...t.titlesOf(t.packOf(link))].sort());
    }
    expect(started.rotation.running).toBe(true);
    expect(started.rotation.channels.map((c) => c.ends_at)).toEqual(Array(3).fill("2026-11-13T20:20:00.000Z"));
  });

  test("when a pack is over that channel gets a different one, still not shared, on the same cadence", async () => {
    const t = await setup();
    await fivePacks(t);
    await t.rotation.start("smp");
    for (let round = 0; round < 6; round++) {
      const before = new Map([JOCHEM, GUEST, THIRD].map((l) => [l.userId, t.packOf(l)!.id]));
      t.advance(20 * MIN + 2_000);
      await t.rotation.tick();
      const after = [JOCHEM, GUEST, THIRD].map((l) => t.packOf(l)!.id);
      expect(new Set(after).size).toBe(3);
      for (const link of [JOCHEM, GUEST, THIRD]) {
        expect(t.packOf(link)!.id).not.toBe(before.get(link.userId));
        expect(t.liveOn(link)).toEqual(["manual", ...t.titlesOf(t.packOf(link))].sort());
      }
    }
    // Started at the end of the last pack, not at the tick (2 s late each round).
    expect(t.assignments.get(JOCHEM.userId)!.startedAt).toBe("2026-11-13T22:00:00.000Z");
  });

  test("with fewer packs than streamers they share as little as possible", async () => {
    const t = await setup();
    await t.pack("A", 20, ["nova"]);
    await t.pack("B", 20, ["storm"]);
    await t.rotation.start("smp");
    const mine = [JOCHEM, GUEST, THIRD].map((l) => t.packOf(l)!.id);
    expect(new Set(mine).size).toBe(2);
  });

  test("one streamer never gets the same pack twice in a row", async () => {
    const t = await setup([JOCHEM]);
    await t.pack("A", 5, ["nova"]);
    await t.pack("B", 5, ["storm"]);
    await t.pack("C", 5, ["launch"]);
    await t.rotation.start("smp");
    const seen: string[] = [t.packOf(JOCHEM)!.name];
    for (let i = 0; i < 8; i++) {
      await t.rotation.next("smp");
      seen.push(t.packOf(JOCHEM)!.name);
    }
    for (let i = 1; i < seen.length; i++) expect(seen[i]).not.toBe(seen[i - 1]);
  });

  test("editing a pack reward doesn't put it live on every channel", async () => {
    const t = await setup();
    await fivePacks(t);
    await t.rotation.start("smp");
    const holder = [JOCHEM, GUEST, THIRD].find((l) => t.titlesOf(t.packOf(l)).includes("nova"));
    await t.rewards.save("smp", t.ids.nova!, { ...CONFIG, title: "nova", cost: 1234 });
    for (const link of [JOCHEM, GUEST, THIRD]) expect(t.liveOn(link).includes("nova")).toBe(link === holder);
  });

  test("takes the old pack out before putting the new one in", async () => {
    const t = await setup([JOCHEM]);
    await t.pack("A", 5, ["nova"]);
    await t.pack("B", 5, ["launch"]);
    await t.rotation.start("smp");
    const first = t.packOf(JOCHEM)!.name;
    t.twitch.calls.length = 0;
    await t.rotation.next("smp");
    const [out, into] = first === "A" ? ["nova", "launch"] : ["launch", "nova"];
    const i = t.twitch.calls.findIndex((c) => c.includes("enabled=false"));
    const j = t.twitch.calls.findIndex((c) => c.includes(`create ${into}`) || c.includes("enabled=true"));
    expect(i).toBeGreaterThanOrEqual(0);
    expect(i).toBeLessThan(j);
    expect(t.liveOn(JOCHEM)).toEqual(["manual", into].sort());
    expect(t.liveOn(JOCHEM)).not.toContain(out);
  });

  test("announces a new pack only on channels that switched and want it", async () => {
    const t = await setup([JOCHEM, { ...GUEST, announcePacks: false }]);
    await t.pack("A", 10, ["nova"]);
    await t.pack("B", 20, ["storm"]);
    await t.pack("C", 20, ["launch"]);
    await t.rotation.start("smp");
    expect(t.announced).toEqual(["122604941: New channel point rewards are live! Check them out."]);
  });

  test("a streamer linked later gets a pack on the next tick", async () => {
    const links = [JOCHEM, GUEST];
    const t = await setup(links);
    await fivePacks(t);
    await t.rotation.start("smp");
    links.push(THIRD);
    await t.rotation.tick();
    expect(t.packOf(THIRD)).not.toBeNull();
    expect(new Set([JOCHEM, GUEST, THIRD].map((l) => t.packOf(l)!.id)).size).toBe(3);
    // Rewards in no pack come with a sync (rewards.sync), not with the rotation.
    expect(t.liveOn(THIRD)).toEqual(t.titlesOf(t.packOf(THIRD)).sort());
  });

  test("after a long outage the next pack starts now, not in the past", async () => {
    const t = await setup([JOCHEM]);
    await t.pack("A", 5, ["nova"]);
    await t.pack("B", 5, ["launch"]);
    await t.rotation.start("smp");
    t.advance(60 * MIN);
    await t.rotation.tick();
    expect(t.assignments.get(JOCHEM.userId)!.startedAt).toBe("2026-11-13T21:00:00.000Z");
  });

  test("stop leaves what's live alone, and deleting a live pack gives its channel a new one", async () => {
    const t = await setup([JOCHEM]);
    await t.pack("A", 5, ["nova"]);
    await t.pack("B", 5, ["launch"]);
    await t.rotation.start("smp");
    const first = t.packOf(JOCHEM)!;
    await t.rotation.deletePack("smp", first.id);
    expect(t.packOf(JOCHEM)!.id).not.toBe(first.id);
    expect(t.liveOn(JOCHEM)).toEqual(["manual", ...t.titlesOf(t.packOf(JOCHEM))].sort());
    const kept = t.liveOn(JOCHEM);
    await t.rotation.stop("smp");
    t.advance(60 * MIN);
    await t.rotation.tick();
    expect(t.state().running).toBe(false);
    expect(t.liveOn(JOCHEM)).toEqual(kept);
  });

  test("deleting a pack while stopped takes its rewards out", async () => {
    const t = await setup([JOCHEM]);
    await t.pack("A", 5, ["nova"]);
    await t.pack("B", 5, ["launch"]);
    await t.rotation.start("smp");
    await t.rotation.stop("smp");
    await t.rotation.deletePack("smp", t.packOf(JOCHEM)!.id);
    expect(t.packOf(JOCHEM)).toBeNull();
    expect(t.liveOn(JOCHEM)).toEqual(["manual"]);
  });

  test("a pack only takes the server's own rewards and needs a sane duration", async () => {
    const t = await setup([JOCHEM]);
    const result = await t.rotation.savePack("smp", null, { name: " A ", duration_minutes: 5, reward_ids: ["someone-elses"] });
    expect(result.packs[0]).toMatchObject({ name: "A", rewardIds: [] });
    await expect(t.rotation.savePack("smp", null, { name: "B", duration_minutes: 0, reward_ids: [] })).rejects.toThrow(/1 to 1440/);
  });
});

describe("pickPacks", () => {
  const P = (id: string): Pack => ({ id, name: id, durationMinutes: 20, position: 0, rewardIds: [] });

  test("three streamers on three packs all move to another one (no repeat, no share)", () => {
    const packs = [P("a"), P("b"), P("c")];
    const current = new Map([["x", "a"], ["y", "b"], ["z", "c"]]);
    for (let seed = 1; seed < 30; seed++) {
      const picks = pickPacks(packs, ["x", "y", "z"], current, seeded(seed));
      expect(new Set([...picks.values()].map((p) => p.id)).size).toBe(3);
      for (const [user, pack] of picks) expect(pack.id).not.toBe(current.get(user));
    }
  });

  test("keeps away from packs held by streamers that aren't switching", () => {
    const packs = [P("a"), P("b"), P("c")];
    const picks = pickPacks(packs, ["x"], new Map([["x", "a"], ["y", "b"]]), seeded(3));
    expect(picks.get("x")!.id).toBe("c");
  });
});
