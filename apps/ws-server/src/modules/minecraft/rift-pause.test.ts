import { describe, expect, test } from "bun:test";
import { createMinecraftBridge, type MinecraftSocket } from "./bridge";
import { createRewardsService } from "./rewards";
import type { PlayerLink } from "./rewards-store";
import { createRiftPause, type RiftPauseEvent } from "./rift-pause";
import { CONFIG, fakeTwitch, GUEST, JOCHEM, memoryStore, TS } from "./test-fakes";

async function setup(links: PlayerLink[] = [JOCHEM, GUEST]) {
  const { store } = memoryStore(links);
  const twitch = fakeTwitch();
  const rewards = createRewardsService({ store, twitch: twitch.api, log: () => {} });
  for (const title of ["Supernova", "Launch"]) {
    const { reward } = await rewards.save("smp", null, { ...CONFIG, title });
    await rewards.setRotation("smp", reward.id, true);
  }
  await rewards.save("smp", null, { ...CONFIG, title: "Draft" });
  twitch.calls.length = 0;

  const bridge = createMinecraftBridge({ resultTimeoutMs: 60_000, newRequestId: () => "req", now: () => 0, log: () => {} });
  const mod: MinecraftSocket = { send: (d: string) => d.length, close: () => {} };
  bridge.connect("smp", mod);
  const fromMod = (m: Record<string, unknown>) => bridge.handleMessage("smp", mod, JSON.stringify({ v: 1, timestamp: TS, ...m }));
  fromMod({ type: "hello", plugin_version: "1", server_version: "26.3", actions: [], online_players: links.map((l) => ({ uuid: l.playerUuid, name: l.playerName })) });
  const pause = createRiftPause({ bridge, store, twitch: twitch.api, log: () => {} });
  const events: RiftPauseEvent[] = [];
  pause.listen((e) => events.push(e));
  return { pause, calls: twitch.calls, events, fromMod, bridge, mod };
}
const settle = () => new Promise((r) => setTimeout(r, 5));
const player = (l: PlayerLink) => ({ uuid: l.playerUuid, name: l.playerName });

describe("rift pause", () => {
  test("pauses only that streamer's copies in the rift and unpauses them after, in order", async () => {
    const { pause, calls, events, fromMod } = await setup();
    fromMod({ type: "rift.enter", player: player(GUEST), data: {} });
    expect(pause.paused("smp", GUEST.playerUuid)).toBe(true);
    await settle();
    fromMod({ type: "rift.exit", player: player(GUEST), data: {} });
    await settle();
    expect(calls).toEqual([
      "1116785255 update tw-2 enabled=undefined paused=true",
      "1116785255 update tw-4 enabled=undefined paused=true",
      "1116785255 update tw-2 enabled=undefined paused=false",
      "1116785255 update tw-4 enabled=undefined paused=false",
    ]);
    expect(events.map((e) => [e.paused, e.reason, e.count])).toEqual([[true, "rift", 2], [false, "live", 2]]);
  });

  test("leaves players without a link, or without the scope, alone", async () => {
    for (const links of [[GUEST], [{ ...JOCHEM, twitchScopes: ["channel:read:redemptions"] }, GUEST]]) {
      const { calls, fromMod } = await setup(links);
      fromMod({ type: "rift.enter", player: player(JOCHEM), data: {} });
      await settle();
      expect(calls).toEqual([]);
    }
  });

  test("pauses a streamer's copies while they're not in Minecraft, and unpauses when they join", async () => {
    const { pause, calls, events, fromMod } = await setup();
    fromMod({ type: "player.quit", player: player(GUEST), data: {} });
    await settle();
    expect(pause.paused("smp", GUEST.playerUuid)).toBe(true);
    expect(pause.paused("smp", JOCHEM.playerUuid)).toBe(false);
    fromMod({ type: "player.join", player: player(GUEST), data: {} });
    await settle();
    expect(calls).toEqual([
      "1116785255 update tw-2 enabled=undefined paused=true",
      "1116785255 update tw-4 enabled=undefined paused=true",
      "1116785255 update tw-2 enabled=undefined paused=false",
      "1116785255 update tw-4 enabled=undefined paused=false",
    ]);
    expect(events.map((e) => [e.reason, e.paused])).toEqual([["offline", true], ["live", false]]);
  });

  test("a quit and rejoin before Twitch was touched ends live, with no extra calls", async () => {
    const { calls, fromMod } = await setup();
    fromMod({ type: "player.quit", player: player(GUEST), data: {} });
    fromMod({ type: "player.join", player: player(GUEST), data: {} });
    await settle();
    // Both updates read the state when they run: already live again, so the first one is the only change.
    expect(calls.filter((c) => c.includes("paused=true"))).toEqual([]);
  });

  test("leaving the rift while logged out stays paused (offline)", async () => {
    const { pause, fromMod } = await setup();
    fromMod({ type: "rift.enter", player: player(GUEST), data: {} });
    fromMod({ type: "player.quit", player: player(GUEST), data: {} });
    await settle();
    expect(pause.paused("smp", GUEST.playerUuid)).toBe(true);
  });

  test("the server going offline pauses everyone; its hello unpauses whoever is online", async () => {
    const { pause, calls, events, fromMod, bridge, mod } = await setup();
    bridge.disconnect("smp", mod);
    await settle();
    expect(pause.paused("smp", JOCHEM.playerUuid)).toBe(true);
    expect(events.map((e) => [e.playerName, e.reason])).toEqual([["Jochemwhite_", "server_offline"], ["jeb_", "server_offline"]]);
    calls.length = 0;
    bridge.connect("smp", mod);
    fromMod({ type: "hello", plugin_version: "1", server_version: "26.3", actions: [], online_players: [player(JOCHEM)] });
    await settle();
    expect(pause.paused("smp", JOCHEM.playerUuid)).toBe(false);
    expect(pause.paused("smp", GUEST.playerUuid)).toBe(true);
    // Only Jochem changed (jeb_ stays paused, now because he isn't on).
    expect(calls).toEqual(["122604941 update tw-1 enabled=undefined paused=false", "122604941 update tw-3 enabled=undefined paused=false"]);
  });
});
