import { describe, expect, test } from "bun:test";
import { createMinecraftBridge, type MinecraftSocket } from "./bridge";
import { createRedemptionHandler, type RedemptionEvent } from "./redemptions";
import { createRewardsService } from "./rewards";
import type { PlayerLink } from "./rewards-store";
import { CONFIG, fakeTwitch, GUEST, JOCHEM, memoryStore, TS } from "./test-fakes";

const AVATAR = "https://static-cdn.jtvnw.net/jtv_user_pictures/abc-profile_image-300x300.png";

function service(links: PlayerLink[] = [JOCHEM]) {
  const { store, rows, instances } = memoryStore(links);
  const twitch = fakeTwitch();
  const rewards = createRewardsService({ store, twitch: twitch.api, log: () => {} });
  return { store, rows, instances, twitch, rewards };
}

describe("minecraft rewards", () => {
  test("a new reward stays off Twitch until it goes into rotation, then is on every channel", async () => {
    const t = service([JOCHEM, GUEST]);
    const { reward } = await t.rewards.save("smp", null, CONFIG);
    expect(t.twitch.calls).toEqual([]);

    await t.rewards.setRotation("smp", reward.id, true);
    expect(t.twitch.calls).toEqual(["122604941 create Supernova enabled=true", "1116785255 create Supernova enabled=true"]);
    expect(t.instances.map((i) => i.userId)).toEqual([JOCHEM.userId, GUEST.userId]);

    t.twitch.calls.length = 0;
    await t.rewards.setRotation("smp", reward.id, false);
    expect(t.twitch.calls).toEqual(["122604941 update tw-1 enabled=false paused=false", "1116785255 update tw-2 enabled=false paused=false"]);
  });

  test("an edit reaches every copy, and a channel that deleted its copy gets a new one", async () => {
    const t = service([JOCHEM, GUEST]);
    const { reward } = await t.rewards.save("smp", null, CONFIG);
    await t.rewards.setRotation("smp", reward.id, true);
    t.twitch.live.delete("tw-2");
    t.twitch.calls.length = 0;

    const saved = await t.rewards.save("smp", reward.id, { ...CONFIG, cost: 6000 });
    expect(saved.errors).toEqual([]);
    expect(t.twitch.calls).toEqual([
      "122604941 update tw-1 enabled=true paused=false",
      "1116785255 update tw-2 enabled=true paused=false",
      "1116785255 create Supernova enabled=true",
    ]);
  });

  test("sync gives a newly linked streamer the rewards that are live", async () => {
    const links = [JOCHEM];
    const t = service(links);
    const { reward } = await t.rewards.save("smp", null, CONFIG);
    await t.rewards.setRotation("smp", reward.id, true);
    links.push(GUEST);
    t.twitch.calls.length = 0;
    await t.rewards.sync("smp");
    expect(t.twitch.calls).toEqual(["122604941 update tw-1 enabled=true paused=false", "1116785255 create Supernova enabled=true"]);
  });

  test("a streamer without the permission is reported, the others still get it", async () => {
    const t = service([{ ...GUEST, twitchScopes: ["channel:read:redemptions"] }, JOCHEM]);
    const { reward } = await t.rewards.save("smp", null, CONFIG);
    const on = await t.rewards.setRotation("smp", reward.id, true);
    expect(on.errors).toEqual(["penetreermeneer: Twitch permission missing (channel:manage:redemptions)"]);
    expect(t.twitch.calls).toEqual(["122604941 create Supernova enabled=true"]);
    expect(on.reward.in_rotation).toBe(true);
  });

  test("delete removes every copy", async () => {
    const t = service([JOCHEM, GUEST]);
    const { reward } = await t.rewards.save("smp", null, CONFIG);
    await t.rewards.setRotation("smp", reward.id, true);
    await t.rewards.remove("smp", reward.id);
    expect(t.rows.size).toBe(0);
    expect(t.instances).toEqual([]);
    expect(t.twitch.calls.filter((c) => c.includes("delete"))).toEqual(["122604941 delete tw-1", "1116785255 delete tw-2"]);
  });

  test("settings that don't fit the action are refused before saving", async () => {
    const t = service();
    await expect(t.rewards.save("smp", null, { ...CONFIG, metadata_template: { level: 99 } })).rejects.toThrow(/settings don't fit/);
    expect(t.rows.size).toBe(0);
  });
});

describe("minecraft redemptions", () => {
  async function setup(opts: { action?: string; template?: Record<string, unknown>; links?: PlayerLink[] } = {}) {
    const action = opts.action ?? "disaster.supernova";
    const links = opts.links ?? [JOCHEM, GUEST];
    const t = service(links);
    const { reward } = await t.rewards.save("smp", null, { ...CONFIG, action, metadata_template: opts.template ?? { level: 2 } });
    await t.rewards.setRotation("smp", reward.id, true);
    t.twitch.calls.length = 0;

    let nextId = 1;
    const bridge = createMinecraftBridge({ resultTimeoutMs: 60_000, newRequestId: () => `req-${nextId++}`, now: () => 1_000_000, log: () => {} });
    const sent: Record<string, unknown>[] = [];
    const mod: MinecraftSocket = { send: (d: string) => (sent.push(JSON.parse(d)), d.length), close: () => {} };
    bridge.connect("smp", mod);
    const fromMod = (m: Record<string, unknown>) => bridge.handleMessage("smp", mod, JSON.stringify({ v: 1, timestamp: TS, ...m }));
    fromMod({
      type: "hello",
      plugin_version: "1",
      server_version: "26.3",
      actions: [{ action, description: "" }],
      online_players: links.map((l) => ({ uuid: l.playerUuid, name: l.playerName })),
    });

    const events: RedemptionEvent[] = [];
    const chatLines: string[] = [];
    const chat = () => ({ sendMessage: async ({ message }: { message: string }) => void chatLines.push(message) });
    const avatar = async (userId: string) => (userId === "999" ? AVATAR : undefined);
    const handler = createRedemptionHandler({ bridge, store: t.store, twitch: t.twitch.api, chat, avatar, log: () => {} });
    handler.listen((e) => events.push(e));
    /** A redeem of the copy on `channel`'s channel, as the bot reports it for account `as`. */
    const redeem = (channel: PlayerLink = JOCHEM, status = "unfulfilled", as: string = channel.userId) =>
      handler.handle(as, {
        id: "redeem-1",
        broadcaster_user_id: channel.twitchUserId,
        broadcaster_user_login: channel.twitchLogin,
        broadcaster_user_name: channel.twitchLogin,
        user_id: "999",
        user_login: "viewer",
        user_name: "Viewer",
        user_input: "",
        status,
        reward: { id: t.instances.find((i) => i.userId === channel.userId)!.twitchRewardId, title: "x", cost: 1, prompt: "" },
        redeemed_at: TS,
      });
    return { twitch: t.twitch, sent, fromMod, events, redeem, chatLines };
  }
  const tick = () => new Promise((r) => setTimeout(r, 0));

  test("runs on the player of the channel it was redeemed on, and settles there", async () => {
    const { twitch, sent, fromMod, redeem } = await setup();
    const done = redeem(GUEST);
    await tick();
    expect(sent.at(-1)).toMatchObject({ type: "action.trigger", action: "disaster.supernova", player_uuid: GUEST.playerUuid, viewer_name: "Viewer", metadata: { level: 2 } });
    fromMod({ type: "action.result", request_id: sent.at(-1)!.request_id, action: "disaster.supernova", status: "ok" });
    await done;
    expect(twitch.calls).toEqual(["1116785255 settle tw-2 redeem-1 FULFILLED"]);
  });

  test("a loot crate carries the redeemer's profile picture, other actions don't", async () => {
    const crate = await setup({ action: "event.loot_crate", template: { pool: "rare" } });
    void crate.redeem(JOCHEM);
    await tick();
    await tick();
    expect(crate.sent.at(-1)).toMatchObject({ action: "event.loot_crate", viewer_avatar: AVATAR });
    const nova = await setup();
    void nova.redeem(JOCHEM);
    await tick();
    expect(nova.sent.at(-1)).toMatchObject({ action: "disaster.supernova" });
    expect(nova.sent.at(-1)).not.toHaveProperty("viewer_avatar");
  });

  test("a copy reported for another account is ignored", async () => {
    const { sent, redeem } = await setup();
    const before = sent.length;
    await redeem(GUEST, "unfulfilled", JOCHEM.userId);
    expect(sent.length).toBe(before);
  });

  test("refunds when the mod says it couldn't run, quietly by default", async () => {
    const { twitch, sent, fromMod, events, redeem, chatLines } = await setup();
    const done = redeem();
    await tick();
    fromMod({ type: "action.result", request_id: sent.at(-1)!.request_id, action: "disaster.supernova", status: "player_offline" });
    await done;
    expect(twitch.calls).toEqual(["122604941 settle tw-1 redeem-1 CANCELED"]);
    expect(events.at(-1)).toMatchObject({ stage: "settled", reason: "the streamer isn't in Minecraft right now" });
    expect(chatLines).toEqual([]);
  });

  test("with announce on, a refund is said in chat with the mod's reason", async () => {
    const loud = { ...JOCHEM, announceRefunds: true };
    const { sent, fromMod, redeem, chatLines } = await setup({ links: [loud] });
    const done = redeem(loud);
    await tick();
    fromMod({ type: "action.result", request_id: sent.at(-1)!.request_id, action: "disaster.supernova", status: "rejected", message: "too_low" });
    await done;
    expect(chatLines).toEqual(['@Viewer your "Supernova" redeem was refunded: the streamer is too deep underground.']);
  });

  test("a minion settles on control.rejected", async () => {
    const { twitch, sent, fromMod, events, redeem } = await setup({ action: "control.minion", template: { viewer_id: "{user_id}", mode: "help" } });
    const done = redeem();
    await tick();
    expect(sent.at(-1)).toMatchObject({ metadata: { viewer_id: "999", mode: "help" } });
    const requestId = sent.at(-1)!.request_id;
    fromMod({ type: "action.result", request_id: requestId, action: "control.minion", status: "ok" });
    await done;
    expect(events.at(-1)?.stage).toBe("waiting");
    fromMod({ type: "control.rejected", player: { uuid: JOCHEM.playerUuid, name: JOCHEM.playerName }, data: { viewer_name: "Viewer", reason: "max_minions", request_id: requestId } });
    await tick();
    expect(twitch.calls).toEqual(["122604941 settle tw-1 redeem-1 CANCELED"]);
  });

  test("the Wizard settles on wizard.done: fulfilled when he answered, refunded with the reason when not", async () => {
    for (const [data, settle] of [
      [{ completed: true, actions: 1 }, "FULFILLED"],
      [{ completed: false, reason: "no_answer" }, "CANCELED"],
    ] as const) {
      const { twitch, sent, fromMod, events, redeem } = await setup({ action: "wizard.ask", template: { question: "Kun je me laten vliegen?" } });
      const done = redeem();
      await tick();
      const requestId = sent.at(-1)!.request_id;
      fromMod({ type: "action.result", request_id: requestId, action: "wizard.ask", status: "ok" });
      await done;
      expect(events.at(-1)?.stage).toBe("waiting");
      fromMod({ type: "wizard.done", player: { uuid: JOCHEM.playerUuid, name: JOCHEM.playerName }, data: { request_id: requestId, ...data } });
      await tick();
      expect(twitch.calls).toEqual([`122604941 settle tw-1 redeem-1 ${settle}`]);
      if (settle === "CANCELED") expect(events.at(-1)?.reason).toBe("the Wizard couldn't come up with an answer");
    }
  });

  test("a skip-queue redemption runs but isn't settled", async () => {
    const { twitch, sent, fromMod, events, redeem } = await setup();
    const done = redeem(JOCHEM, "fulfilled");
    await tick();
    fromMod({ type: "action.result", request_id: sent.at(-1)!.request_id, action: "disaster.supernova", status: "ok" });
    await done;
    expect(twitch.calls).toEqual([]);
    expect(events.at(-1)?.stage).toBe("unsettleable");
  });
});
