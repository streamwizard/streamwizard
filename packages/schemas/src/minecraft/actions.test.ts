import { describe, expect, test } from "bun:test";
import { actionTriggerSchema, type MinecraftActionKey } from "./actions";
import { backendToModSchema } from "./bridge";

const PLAYER = "069a79f4-44e9-4726-a5be-fca90e38aaf5";
const base = { type: "action.trigger", request_id: "req-1", player_uuid: PLAYER, streamer_id: "sw-user-1", viewer_name: "CoolViewer" };

/** One realistic trigger per action, with every metadata key it takes. */
const VALID: Record<MinecraftActionKey, Record<string, unknown> | undefined> = {
  "jumpscare.door_scare": undefined,
  "jumpscare.welcome_home": {},
  "jumpscare.enderman": undefined,
  "jumpscare.fake_damage": undefined,
  "jumpscare.fireworks": undefined,
  "jumpscare.spinning_player": undefined,
  "event.launch": undefined,
  "event.random_mob_spawn": { mob_list: ["zombie", "cave_spider"], viewer_list: ["CoolViewer", "Other"], amount: 3 },
  "event.celebration": {
    intensity: "extreme",
    fireworks: 15,
    volume: 2,
    duration: 10,
    color: "#FF8800",
    title: "New sub!",
    subtitle: "CoolViewer",
    message: "Thanks for the sub",
    enable_fireworks: true,
    enable_sounds: false,
    show_title: true,
    show_chat: true,
    broadcast: true,
  },
  "event.loot_crate": { pool: "epic", spot: "spawn" },
  "disaster.supernova": { level: 10, homing: false, speed: 0.25 },
  "disaster.windstorm": {
    level: 5,
    force: 2,
    intensity: 0.1,
    duration: 60,
    ticks: 1200,
    radius: 5,
    range: 50,
    volume: 0,
    particles: 3,
    effects: "maximum",
    targets: "mobs",
    exclude_flying: true,
    max_velocity: 5,
    distance_falloff: false,
    direction: "southwest",
    angle: -90,
  },
  "trap.mimic": { viewer_name: "CoolViewer", viewer_id: "123456789", expires_after: 900, reputation: { tier: "gold", score: 4 } },
  "control.minion": { viewer_id: "123456789", mode: "troll", viewer_name: "CoolViewer", duration: 120, voice_id: "voice-1" },
  "control.input": { viewer_id: "123456789", command: "say", args: "hello chat" },
  "wizard.ask": { question: "Kun je me laten vliegen?" },
};

describe("action.trigger", () => {
  for (const [action, metadata] of Object.entries(VALID)) {
    test(`${action} passes with its own metadata`, () => {
      const message = { ...base, action, ...(metadata ? { metadata } : {}) };
      expect(backendToModSchema.parse(message)).toEqual(message as never);
    });
  }

  test("each action refuses another action's metadata", () => {
    expect(actionTriggerSchema.safeParse({ ...base, action: "disaster.supernova", metadata: { amount: 3 } }).success).toBe(false);
    expect(actionTriggerSchema.safeParse({ ...base, action: "jumpscare.enderman", metadata: { level: 1 } }).success).toBe(false);
    expect(actionTriggerSchema.safeParse({ ...base, action: "event.loot_crate", metadata: { mode: "help" } }).success).toBe(false);
  });

  test("unknown actions, extra top-level keys and a v other than 1 are refused", () => {
    for (const bad of [
      { ...base, action: "disaster.nuke" },
      { ...base, action: "event.launch", extra: true },
      { ...base, action: "event.launch", v: 2 },
      { ...base, action: "event.launch", player_uuid: "Notch" },
      { ...base, action: "event.launch", viewer_name: "" },
    ]) {
      expect(backendToModSchema.safeParse(bad).success).toBe(false);
    }
    expect(backendToModSchema.safeParse({ ...base, action: "event.launch", v: 1 }).success).toBe(true);
  });

  test("metadata takes real types and the mod's ranges, not what the mod would quietly fix", () => {
    const refused: [MinecraftActionKey, Record<string, unknown>][] = [
      ["event.random_mob_spawn", { mob_list: "zombie,cow" }],
      ["event.random_mob_spawn", { mob_list: ["minecraft:zombie"] }],
      ["event.random_mob_spawn", { amount: 0 }],
      ["event.random_mob_spawn", { amount: "3" }],
      ["event.celebration", { color: "-12345" }],
      ["event.celebration", { color: "#12345" }],
      ["event.celebration", { intensity: "huge" }],
      ["event.celebration", { fireworks: 16 }],
      ["event.celebration", { broadcast: "true" }],
      ["disaster.supernova", { level: 11 }],
      ["disaster.supernova", { level: 2.5 }],
      ["disaster.supernova", { speed: 5 }],
      ["disaster.windstorm", { ticks: 19 }],
      ["disaster.windstorm", { direction: "up" }],
      ["disaster.windstorm", { targets: "players,mobs" }],
      ["trap.mimic", { expires_after: 5 }],
      ["trap.mimic", { reputation: { nested: { deep: true } } }],
      ["control.minion", { mode: "help" }],
      ["control.minion", { viewer_id: "1", mode: "HELP" }],
      ["control.minion", { viewer_id: "1", mode: "help", duration: 5 }],
      ["control.input", { viewer_id: "1", command: "!come" }],
      ["control.input", { viewer_id: "1", command: "fly" }],
      ["wizard.ask", {}],
      ["wizard.ask", { question: "   " }],
      ["wizard.ask", { question: "x".repeat(201) }],
      ["wizard.ask", { question: "hi", speak: "verbatim" }],
    ];
    for (const [action, metadata] of refused) {
      expect({ action, metadata, ok: actionTriggerSchema.safeParse({ ...base, action, metadata }).success }).toEqual({ action, metadata, ok: false });
    }
  });
});

describe("ping", () => {
  test("type only, or with a request id; nothing else", () => {
    expect(backendToModSchema.safeParse({ type: "ping" }).success).toBe(true);
    expect(backendToModSchema.safeParse({ type: "ping", v: 1, request_id: "p-1" }).success).toBe(true);
    expect(backendToModSchema.safeParse({ type: "ping", ts: 5 }).success).toBe(false);
    expect(backendToModSchema.safeParse({ type: "pong" }).success).toBe(false);
  });
});
