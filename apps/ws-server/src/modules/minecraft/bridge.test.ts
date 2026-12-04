import { describe, expect, test } from "bun:test";
import { createMinecraftBridge, type MinecraftSocket, type TriggerRequest } from "./bridge";

const STREAMER = { uuid: "069a79f4-44e9-4726-a5be-fca90e38aaf5", name: "Notch" };
const GUEST = { uuid: "853c80ef-3c37-49fd-aa49-938b674adae6", name: "jeb_" };
const TS = "2026-11-13T09:41:07.123Z";

function fakeSocket() {
  const sent: Record<string, unknown>[] = [];
  const socket: MinecraftSocket & { sent: typeof sent; closed: number | null; drop: boolean } = {
    sent,
    closed: null,
    drop: false,
    send(data: string) {
      if (socket.drop) return 0;
      sent.push(JSON.parse(data));
      return data.length;
    },
    close(code?: number) {
      socket.closed = code ?? 1000;
    },
  };
  return socket;
}

function setup(options: { timeoutMs?: number; actions?: string[] } = {}) {
  const logs: string[] = [];
  let now = 1_000_000;
  let nextId = 1;
  const bridge = createMinecraftBridge({
    resultTimeoutMs: options.timeoutMs ?? 60_000,
    newRequestId: () => `req-${nextId++}`,
    now: () => now,
    log: (m) => logs.push(m),
  });
  const socket = fakeSocket();
  bridge.connect("smp", socket);
  const receive = (msg: Record<string, unknown>, from: MinecraftSocket = socket) =>
    bridge.handleMessage("smp", from, JSON.stringify({ v: 1, timestamp: TS, ...msg }));
  const hello = (from: MinecraftSocket = socket) =>
    receive(
      {
        type: "hello",
        plugin_version: "1.4.0",
        server_version: "1.21.10",
        actions: (options.actions ?? ["jumpscare.enderman", "event.launch", "trap.mimic", "control.minion", "control.input", "event.loot_crate"]).map(
          (action) => ({ action, description: "" }),
        ),
        online_players: [STREAMER, GUEST],
      },
      from,
    );
  const event = (type: string, player: object, data: object, from: MinecraftSocket = socket) => receive({ type, player, data }, from);
  const result = (request_id: string, action: string, status: string, message?: string) =>
    receive({ type: "action.result", request_id, action, status, ...(message ? { message } : {}) });
  return { bridge, socket, logs, receive, hello, event, result, advance: (ms: number) => (now += ms) };
}

const enderman: TriggerRequest = { action: "jumpscare.enderman", player_uuid: STREAMER.uuid, viewer_name: "CoolViewer" };

describe("request/result matching", () => {
  test("a trigger is sent with a request id and resolves from its own result", async () => {
    const t = setup();
    t.hello();
    const first = t.bridge.trigger("smp", enderman);
    const second = t.bridge.trigger("smp", { action: "event.launch", player_uuid: GUEST.uuid });
    expect(t.socket.sent).toEqual([
      { type: "action.trigger", request_id: "req-1", action: "jumpscare.enderman", player_uuid: STREAMER.uuid, viewer_name: "CoolViewer" },
      { type: "action.trigger", request_id: "req-2", action: "event.launch", player_uuid: GUEST.uuid },
    ]);
    // Out of order on purpose.
    t.result("req-2", "event.launch", "player_offline");
    t.result("req-1", "jumpscare.enderman", "ok");
    expect(await first).toEqual({ sent: true, requestId: "req-1", status: "ok", message: undefined, redeem: "fulfill" });
    expect(await second).toEqual({ sent: true, requestId: "req-2", status: "player_offline", message: undefined, redeem: "refund" });
  });

  test("each status maps to how the redeem is settled", async () => {
    const t = setup();
    t.hello();
    const cases: [TriggerRequest, string, string][] = [
      [{ action: "trap.mimic", player_uuid: STREAMER.uuid }, "ok", "await_events"],
      [{ action: "control.minion", player_uuid: STREAMER.uuid, metadata: { viewer_id: "1", mode: "help" } }, "ok", "await_events"],
      [{ action: "event.loot_crate", player_uuid: STREAMER.uuid }, "rejected", "refund"],
      [enderman, "unknown_action", "refund"],
      [enderman, "invalid", "refund"],
      [enderman, "error", "refund"],
    ];
    for (const [request, status, redeem] of cases) {
      const outcome = t.bridge.trigger("smp", request);
      const sent = t.socket.sent.at(-1) as { request_id: string };
      t.result(sent.request_id, request.action, status);
      expect(await outcome).toMatchObject({ status, redeem });
    }
  });

  test("no result in time: hold, never retried; a late result is logged, not applied", async () => {
    const t = setup({ timeoutMs: 1 });
    t.hello();
    expect(await t.bridge.trigger("smp", enderman)).toEqual({ sent: true, requestId: "req-1", status: "timeout", redeem: "hold" });
    expect(t.socket.sent.length).toBe(1);
    t.result("req-1", "jumpscare.enderman", "ok");
    expect(t.logs.some((l) => l.includes("late action.result"))).toBe(true);
  });

  test("a mod error for the request settles it as refund: the mod never ran it", async () => {
    const t = setup();
    t.hello();
    const outcome = t.bridge.trigger("smp", enderman);
    t.receive({ type: "error", request_id: "req-1", code: "unsupported_version", message: "Plugin speaks protocol v1" });
    expect(await outcome).toEqual({ sent: true, requestId: "req-1", status: "mod_error", code: "unsupported_version", redeem: "refund" });
  });

  test("a dropped connection settles pending triggers as hold", async () => {
    const t = setup();
    t.hello();
    const outcome = t.bridge.trigger("smp", enderman);
    t.bridge.disconnect("smp", t.socket);
    expect(await outcome).toEqual({ sent: true, requestId: "req-1", status: "disconnected", redeem: "hold" });
  });

  test("a frame Bun dropped never reached the mod: refund", async () => {
    const t = setup();
    t.hello();
    t.socket.drop = true;
    expect(await t.bridge.trigger("smp", enderman)).toEqual({ sent: false, refused: "not_connected", redeem: "refund" });
  });
});

describe("refused before sending", () => {
  test("not connected, no hello yet, an action the server didn't list, an offline player, a bad trigger", async () => {
    const t = setup({ actions: ["jumpscare.enderman"] });
    expect(await t.bridge.trigger("other", enderman)).toMatchObject({ refused: "not_connected" });
    expect(await t.bridge.trigger("smp", enderman)).toMatchObject({ refused: "not_ready" });
    t.hello();
    expect(await t.bridge.trigger("smp", { action: "event.launch", player_uuid: STREAMER.uuid })).toMatchObject({ refused: "unsupported_action" });
    expect(await t.bridge.trigger("smp", { ...enderman, player_uuid: "a3b2c1d0-1111-4222-8333-444455556666" })).toMatchObject({
      refused: "player_offline",
    });
    expect(await t.bridge.trigger("smp", { ...enderman, metadata: { level: 3 } } as never)).toMatchObject({ refused: "invalid_trigger" });
    expect(t.socket.sent).toEqual([]);
  });

  test("players come and go with player.join and player.quit", async () => {
    const t = setup();
    t.hello();
    t.event("player.quit", STREAMER, {});
    expect(await t.bridge.trigger("smp", enderman)).toMatchObject({ refused: "player_offline" });
    t.event("player.join", STREAMER, {});
    void t.bridge.trigger("smp", enderman);
    expect(t.socket.sent.length).toBe(1);
  });
});

describe("rifts", () => {
  test("a player in their rift gets no redeems until they leave", async () => {
    const t = setup();
    t.hello();
    t.event("rift.enter", STREAMER, { slot: 1, owner: STREAMER.uuid, owner_name: "Notch", guest: false });
    expect(await t.bridge.trigger("smp", enderman)).toEqual({ sent: false, refused: "in_rift", redeem: "refund" });
    expect(await t.bridge.trigger("smp", { action: "trap.mimic", player_uuid: STREAMER.uuid })).toMatchObject({ refused: "in_rift" });
    t.event("rift.exit", STREAMER, { slot: 1, owner: STREAMER.uuid, owner_name: "Notch", guest: false });
    void t.bridge.trigger("smp", enderman);
    expect(t.socket.sent.length).toBe(1);
  });

  test("control.input still goes through: it only steers a minion", () => {
    const t = setup();
    t.hello();
    t.event("rift.enter", STREAMER, {});
    void t.bridge.trigger("smp", { action: "control.input", player_uuid: STREAMER.uuid, metadata: { viewer_id: "1", command: "come" } });
    expect(t.socket.sent.length).toBe(1);
  });

  test("rift state outlives a reconnect and a logout, since hello doesn't carry it", async () => {
    const t = setup();
    t.hello();
    t.event("rift.enter", GUEST, { slot: 3, owner: STREAMER.uuid, owner_name: "Notch", guest: true });
    t.event("player.quit", GUEST, {});
    t.bridge.disconnect("smp", t.socket);
    const again = fakeSocket();
    t.bridge.connect("smp", again);
    t.hello(again);
    expect(await t.bridge.trigger("smp", { ...enderman, player_uuid: GUEST.uuid })).toMatchObject({ refused: "in_rift" });
  });
});

describe("connections", () => {
  test("hello after a reconnect replaces the action list and players", async () => {
    const t = setup();
    t.hello();
    t.bridge.disconnect("smp", t.socket);
    expect(t.bridge.state("smp")?.ready).toBe(false);
    const again = fakeSocket();
    t.bridge.connect("smp", again);
    expect(await t.bridge.trigger("smp", enderman)).toMatchObject({ refused: "not_ready" });
    t.bridge.handleMessage(
      "smp",
      again,
      JSON.stringify({ v: 1, timestamp: TS, type: "hello", plugin_version: "1.5.0", server_version: "1.21.10", actions: [], online_players: [GUEST] }),
    );
    expect(t.bridge.state("smp")?.online.has(STREAMER.uuid)).toBe(false);
    expect(await t.bridge.trigger("smp", enderman)).toMatchObject({ refused: "unsupported_action" });
  });

  test("a newer socket for the same server replaces the old one, whose frames are then ignored", () => {
    const t = setup();
    t.hello();
    const newer = fakeSocket();
    t.bridge.connect("smp", newer);
    expect(t.socket.closed).toBe(4000);
    t.hello(t.socket);
    expect(t.bridge.state("smp")?.ready).toBe(false);
    t.bridge.disconnect("smp", t.socket);
    t.hello(newer);
    expect(t.bridge.state("smp")?.ready).toBe(true);
  });

  test("unknown types are logged once and skipped; bad frames never throw", () => {
    const t = setup();
    t.hello();
    t.receive({ type: "weather.thunder", data: {} });
    t.receive({ type: "weather.thunder", data: {} });
    t.bridge.handleMessage("smp", t.socket, "{nope");
    t.receive({ type: "player.join", player: { uuid: "x", name: "" }, data: {} });
    expect(t.logs.filter((l) => l.includes("weather.thunder")).length).toBe(1);
    expect(t.logs.some((l) => l.includes("non-JSON"))).toBe(true);
    expect(t.logs.some((l) => l.includes("malformed player.join"))).toBe(true);
  });
});

describe("minions and traps", () => {
  const minion = { viewer_name: "CoolViewer", viewer_id: "v1", mode: "help", minion_id: "a3b2c1d0-1111-4222-8333-444455556666" };

  test("chat is forwarded from control.started until control.ended", () => {
    const t = setup();
    t.hello();
    expect(t.bridge.activeMinion("smp", "v1")).toBeNull();
    t.event("control.started", STREAMER, { ...minion, duration: 120, mob_type: "fox", baby: false });
    expect(t.bridge.activeMinion("smp", "v1")).toMatchObject({ status: "running", mode: "help" });
    t.event("control.ended", STREAMER, {
      ...minion,
      reason: "timeout",
      stats: { commands_used: 1, damage_dealt: 0, mobs_killed: 0, items_stolen: 0, items_fetched: 0, blocks_mined: 0, time_alive_seconds: 120 },
    });
    expect(t.bridge.activeMinion("smp", "v1")).toBeNull();
  });

  test("after a drop a minion is unknown, and forgotten once well past its expected end", () => {
    const t = setup();
    t.hello();
    t.event("control.started", STREAMER, { ...minion, duration: 60, mob_type: "fox", baby: false });
    t.bridge.disconnect("smp", t.socket);
    expect(t.bridge.activeMinion("smp", "v1")).toMatchObject({ status: "unknown" });
    t.advance(60_000 + 30_000 + 1);
    expect(t.bridge.activeMinion("smp", "v1")).toBeNull();
  });

  test("a mimic is armed on ok, triggered, then resolved; unknown after a drop", async () => {
    const t = setup();
    t.hello();
    const outcome = t.bridge.trigger("smp", { action: "trap.mimic", player_uuid: STREAMER.uuid });
    t.result("req-1", "trap.mimic", "ok");
    await outcome;
    expect(t.bridge.state("smp")?.traps.get("req-1")).toMatchObject({ status: "armed" });
    t.bridge.disconnect("smp", t.socket);
    expect(t.bridge.state("smp")?.traps.get("req-1")).toMatchObject({ status: "unknown" });

    const again = fakeSocket();
    t.bridge.connect("smp", again);
    const trap = { trap: "mimic", trap_id: "4f1a1d2e-9b8c-4d7e-8f6a-5b4c3d2e1f0a", viewer_name: "CoolViewer", request_id: "req-1" };
    const place = { world: "world", x: 1, y: 64, z: 2, stacks: 4 };
    t.event("trap.triggered", STREAMER, { ...trap, ...place }, again);
    expect(t.bridge.state("smp")?.traps.get("req-1")).toMatchObject({ status: "triggered", trapId: trap.trap_id });
    t.event("trap.mimic_killed", STREAMER, { ...trap, ...place, chase_seconds: 8.5, killer: "Notch" }, again);
    expect(t.bridge.state("smp")?.traps.size).toBe(0);
  });
});
