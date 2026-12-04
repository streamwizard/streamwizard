import { describe, expect, test } from "bun:test";
import { parseModMessage, type ModToBackend } from "./bridge";

// Real examples, shaped exactly as the mod builds them (net/Bridge.java,
// Protocol.envelope / Protocol.player and each publisher's JsonObject).

const STREAMER = { uuid: "069a79f4-44e9-4726-a5be-fca90e38aaf5", name: "Notch" };
const GUEST = { uuid: "853c80ef-3c37-49fd-aa49-938b674adae6", name: "jeb_" };
const TS = "2026-11-13T09:41:07.123456789Z";
const env = (type: string, rest: Record<string, unknown>) => ({ v: 1, type, timestamp: TS, ...rest });
const event = (type: string, player: object, data: object) => env(type, { player, data });

const trapCommon = {
  trap: "mimic",
  trap_id: "4f1a1d2e-9b8c-4d7e-8f6a-5b4c3d2e1f0a",
  viewer_name: "CoolViewer",
  viewer_id: "123456789",
  request_id: "req-7",
  streamer_id: "sw-user-1",
};
const controlCommon = {
  viewer_name: "CoolViewer",
  viewer_id: "123456789",
  mode: "help",
  minion_id: "a3b2c1d0-1111-4222-8333-444455556666",
  request_id: "req-9",
  streamer_id: "sw-user-1",
};
const place = { world: "world", x: -120, y: 64, z: 3301 };

const REAL_MESSAGES: Record<ModToBackend["type"], unknown> = {
  hello: env("hello", {
    plugin_version: "1.4.0",
    server_version: "1.21.10",
    actions: [
      { action: "jumpscare.door_scare", description: "A haunting presence awaits behind the next door the player opens." },
      { action: "control.input", description: "A chat command from a viewer who controls a minion (or other viewer-controlled entity)." },
    ],
    online_players: [STREAMER, GUEST],
  }),
  pong: env("pong", { request_id: "ping-1" }),
  "action.result": env("action.result", { request_id: "req-1", action: "event.loot_crate", status: "rejected", message: "Unknown crate pool 'mythic' (pools: common, rare, epic)" }),
  "action.fired": env("action.fired", { request_id: "req-1", action: "jumpscare.enderman", player: STREAMER, streamer_id: "sw-user-1", viewer_name: "Someone", source: "websocket" }),
  error: env("error", { code: "unsupported_version", message: "Plugin speaks protocol v1", request_id: "req-2" }),
  "player.join": event("player.join", GUEST, {}),
  "player.quit": event("player.quit", GUEST, {}),
  "player.death": event("player.death", STREAMER, { message: "Notch was slain by Zombie" }),
  "player.world_change": event("player.world_change", STREAMER, { from: "world", to: "streamwizard_rifts" }),
  "rift.enter": event("rift.enter", GUEST, { slot: 3, owner: STREAMER.uuid, owner_name: "Notch", guest: true, rejoin: true }),
  "rift.exit": event("rift.exit", STREAMER, {}),
  "trap.triggered": event("trap.triggered", STREAMER, { ...trapCommon, ...place, stacks: 9 }),
  "trap.mimic_killed": event("trap.mimic_killed", STREAMER, { ...trapCommon, ...place, stacks: 9, chase_seconds: 12.4, killer: "Notch" }),
  "trap.mimic_escaped": event("trap.mimic_escaped", STREAMER, { ...trapCommon, ...place, stacks: 9, chase_seconds: 60, reason: "time_limit", buried: true }),
  "trap.expired": event("trap.expired", GUEST, { trap: "mimic", trap_id: trapCommon.trap_id, viewer_name: "Someone" }),
  "control.started": event("control.started", STREAMER, { ...controlCommon, duration: 120, mob_type: "fox", baby: false }),
  "control.extended": event("control.extended", STREAMER, { ...controlCommon, duration: 240, added: 120 }),
  "control.ended": event("control.ended", STREAMER, {
    ...controlCommon,
    reason: "streamer_died",
    stats: { commands_used: 14, damage_dealt: 31.5, mobs_killed: 2, items_stolen: 0, items_fetched: 5, blocks_mined: 40, time_alive_seconds: 98.2 },
  }),
  "control.rejected": event("control.rejected", STREAMER, { viewer_name: "CoolViewer", viewer_id: "123456789", mode: "troll", reason: "safe_zone", request_id: "req-3" }),
  "crate.landed": event("crate.landed", STREAMER, { pool: "rare", viewer: "CoolViewer", ...place }),
  "crate.claimed": event("crate.claimed", GUEST, { pool: "rare", viewer: "CoolViewer", ...place }),
};

describe("every message the mod sends", () => {
  for (const [type, message] of Object.entries(REAL_MESSAGES)) {
    test(`${type} parses`, () => {
      const parsed = parseModMessage(JSON.stringify(message));
      expect(parsed).toEqual({ ok: true, msg: message as ModToBackend });
    });
  }

  test("timestamps with no, 3 or 9 fraction digits all parse", () => {
    for (const timestamp of ["2026-11-13T09:41:07Z", "2026-11-13T09:41:07.123Z", "2026-11-13T09:41:07.123456789Z"]) {
      expect(parseModMessage(JSON.stringify({ ...(REAL_MESSAGES.pong as object), timestamp })).ok).toBe(true);
    }
  });

  test("unknown extra keys are dropped, not refused", () => {
    const parsed = parseModMessage(JSON.stringify({ ...(REAL_MESSAGES["player.join"] as object), shiny: true, data: { future: 1 } }));
    expect(parsed).toEqual({ ok: true, msg: REAL_MESSAGES["player.join"] as ModToBackend });
  });
});

describe("frames we skip or drop", () => {
  test("an unknown type is skipped by name, so new mod events don't break us", () => {
    expect(parseModMessage(JSON.stringify(env("weather.thunder", { player: STREAMER, data: {} })))).toEqual({
      ok: false,
      reason: "unknown_type",
      type: "weather.thunder",
    });
  });

  test("non-JSON, arrays and objects without a type are malformed_json", () => {
    for (const raw of ["not json", "[]", "null", JSON.stringify({ v: 1 }), JSON.stringify({ type: 7 })]) {
      expect(parseModMessage(raw)).toEqual({ ok: false, reason: "malformed_json" });
    }
  });

  test("a known type with the wrong shape is malformed", () => {
    const bad = [
      { ...(REAL_MESSAGES["action.result"] as object), status: "maybe" },
      { ...(REAL_MESSAGES["action.result"] as object), v: 2 },
      { ...(REAL_MESSAGES["action.result"] as object), timestamp: "yesterday" },
      event("player.join", { uuid: "not-a-uuid", name: "x" }, {}),
      event("rift.enter", GUEST, { rejoin: false }),
      event("control.ended", STREAMER, { ...controlCommon, reason: "bored", stats: {} }),
      event("trap.triggered", STREAMER, { ...trapCommon, world: "world", x: 1.5, y: 64, z: 0, stacks: 1 }),
    ];
    for (const message of bad) {
      expect(parseModMessage(JSON.stringify(message)).ok).toBe(false);
    }
  });
});

describe("villager chat messages", () => {
  test("village.presence and villager.done parse", () => {
    const presence = parseModMessage(JSON.stringify(env("village.presence", { villages: [{ village: "-12,34", players: [STREAMER.uuid, GUEST.uuid] }] })));
    expect(presence.ok).toBe(true);
    const empty = parseModMessage(JSON.stringify(env("village.presence", { villages: [] })));
    expect(empty.ok).toBe(true);
    const done = parseModMessage(JSON.stringify(env("villager.done", { village: "-12,34", stream_id: "villager:-12,34:3", spoken: true })));
    expect(done.ok).toBe(true);
  });

  test("a village id is a chunk pair", () => {
    const bad = parseModMessage(JSON.stringify(env("village.presence", { villages: [{ village: "plains village", players: [STREAMER.uuid] }] })));
    expect(bad).toEqual({ ok: false, reason: "malformed", type: "village.presence" });
  });

  test("villager.say is strict", async () => {
    const { backendToModSchema } = await import("./bridge");
    const say = { type: "villager.say", village: "-12,34", stream_id: "villager:-12,34:0", chatter: "KaasBoer", text: "hallo dorp", audio: true };
    expect(backendToModSchema.safeParse(say).success).toBe(true);
    expect(backendToModSchema.safeParse({ ...say, extra: 1 }).success).toBe(false);
    expect(backendToModSchema.safeParse({ ...say, text: "x".repeat(141) }).success).toBe(false);
  });
});
