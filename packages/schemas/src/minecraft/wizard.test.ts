import { describe, expect, test } from "bun:test";
import { audioChunkSchema, audioEndSchema, backendToModSchema, parseModMessage, wizardActSchema, wizardPerformSchema } from "./bridge";
import { WIZARD_SOUNDS, WIZARD_SPELL_IDS, WIZARD_SPELLS, wizardActionSchema, wizardActionsSchema, wizardStreamId } from "./wizard";

describe("wizard schemas", () => {
  test("spell ids are unique snake_case, and every spell is described", () => {
    expect(new Set(WIZARD_SPELL_IDS).size).toBe(WIZARD_SPELL_IDS.length);
    for (const spell of WIZARD_SPELLS) {
      expect(spell.id).toMatch(/^[a-z_]+$/);
      expect(spell.description.length).toBeGreaterThan(10);
    }
  });

  test("wizard.arrive may say why he came; an unknown occasion is invalid", () => {
    const arrive = (occasion?: string) =>
      JSON.stringify({
        v: 1,
        type: "wizard.arrive",
        timestamp: "2026-11-14T09:41:07.123Z",
        player: { uuid: "069a79f4-44e9-4726-a5be-fca90e38aaf5", name: "Notch" },
        data: { request_id: "welcome-1", ...(occasion ? { occasion } : {}) },
      });
    expect(parseModMessage(arrive()).ok).toBe(true);
    expect(parseModMessage(arrive("first_join"))).toMatchObject({ ok: true, msg: { data: { occasion: "first_join" } } });
    expect(parseModMessage(arrive("rift_welcome")).ok).toBe(true);
    expect(parseModMessage(arrive("party")).ok).toBe(false);
    const scripted = JSON.parse(arrive("rift_welcome"));
    scripted.data = { ...scripted.data, scripted: true, said: "So. You made it into the Hollow." };
    expect(parseModMessage(JSON.stringify(scripted))).toMatchObject({ ok: true, msg: { data: { scripted: true } } });
  });

  test("sound names are unique snake_case", () => {
    expect(new Set(WIZARD_SOUNDS).size).toBe(WIZARD_SOUNDS.length);
    for (const sound of WIZARD_SOUNDS) expect(sound).toMatch(/^[a-z_]+$/);
  });

  test("wizard.perform and the audio stream are strict backend messages", () => {
    const perform = { type: "wizard.perform", request_id: "req-1", text: "Fly? Of course!", mood: "amused", audio: true, actions: [{ type: "spell", id: "levitate" }] };
    expect(backendToModSchema.safeParse(perform).success).toBe(true);
    expect(wizardPerformSchema.safeParse({ ...perform, actions: [{ type: "spell", id: "fireball" }] }).success).toBe(false);
    expect(wizardPerformSchema.safeParse({ ...perform, extra: 1 }).success).toBe(false);
    expect(wizardPerformSchema.safeParse({ ...perform, sound: "thunder" }).success).toBe(true);
    expect(wizardPerformSchema.safeParse({ ...perform, sound: "entity.wither.spawn" }).success).toBe(false);
    expect(audioChunkSchema.safeParse({ type: "audio.chunk", stream_id: "req-1", seq: 0, pcm: "AAAA" }).success).toBe(true);
    expect(audioChunkSchema.safeParse({ type: "audio.chunk", stream_id: "req-1", seq: 0, pcm: "not base64!" }).success).toBe(false);
    expect(audioEndSchema.safeParse({ type: "audio.end", stream_id: "req-1", samples: 48_000 }).success).toBe(true);
  });

  test("wizard.done parses from the mod", () => {
    const raw = JSON.stringify({
      v: 1,
      type: "wizard.done",
      timestamp: "2026-11-13T09:41:07.123Z",
      player: { uuid: "069a79f4-44e9-4726-a5be-fca90e38aaf5", name: "Notch" },
      data: { request_id: "req-1", completed: false, reason: "no_answer" },
    });
    expect(parseModMessage(raw)).toMatchObject({ ok: true, msg: { type: "wizard.done", data: { completed: false, reason: "no_answer" } } });
  });
});

describe("wizard conversation", () => {
  test("wizard.chat parses from the mod, and a reply carries its turn", () => {
    const raw = JSON.stringify({
      v: 1,
      type: "wizard.chat",
      timestamp: "2026-11-13T09:41:07.123Z",
      player: { uuid: "069a79f4-44e9-4726-a5be-fca90e38aaf5", name: "Notch" },
      data: { request_id: "req-1", turn: 1, message: "what is your name?" },
    });
    expect(parseModMessage(raw).ok).toBe(true);
    const reply = { type: "wizard.perform", request_id: "req-1", turn: 1, text: "Merlin, of course!", mood: "proud", audio: true, actions: [] };
    expect(wizardPerformSchema.safeParse(reply).success).toBe(true);
    expect(wizardPerformSchema.safeParse({ ...reply, turn: 101 }).success).toBe(false);
    expect(wizardStreamId("req-1", 0)).toBe("req-1");
    expect(wizardStreamId("req-1", 2)).toBe("req-1:2");
  });
});

describe("wizard actions", () => {
  test("every action type parses, strictly", () => {
    const ok = [
      { type: "spell", id: "levitate" },
      { type: "command", command: "give @p diamond_sword[enchantments={sharpness:5}]" },
      { type: "mod_action", action: "disaster.supernova", target: "requester", metadata: { level: 2 } },
      { type: "mod_action", action: "event.loot_crate", target: "jeb_" },
      { type: "move", mode: "follow", player: "Jochemwhite_", seconds: 60 },
      { type: "move", mode: "go_to", x: 10, y: 64, z: -3 },
      { type: "guard", seconds: 120 },
      { type: "attack", style: "lightning", seconds: 10 },
      { type: "leave" },
    ];
    for (const action of ok) expect(wizardActionSchema.safeParse(action).success).toBe(true);
    const bad = [
      { type: "mod_action", action: "trap.mimic", target: "requester" },
      { type: "mod_action", action: "event.launch", target: "not a name!" },
      { type: "attack", style: "melee", target: "jeb_" },
      { type: "guard", seconds: 999 },
      { type: "command", command: "" },
    ];
    for (const action of bad) expect(wizardActionSchema.safeParse(action).success).toBe(false);
    expect(wizardActionsSchema.safeParse(Array(5).fill({ type: "leave" })).success).toBe(false);
  });

  test("wizard.act and wizard.result round the repair", () => {
    expect(backendToModSchema.safeParse({ type: "wizard.act", request_id: "req-1", turn: 2, actions: [{ type: "command", command: "time set day" }] }).success).toBe(true);
    // Empty actions are allowed: the act may only carry his temper (a silent reaction to being hit).
    expect(wizardActSchema.safeParse({ type: "wizard.act", request_id: "req-1", turn: 2, actions: [] }).success).toBe(true);
    const raw = JSON.stringify({
      v: 1,
      type: "wizard.result",
      timestamp: "2026-11-13T09:41:07.123Z",
      player: { uuid: "069a79f4-44e9-4726-a5be-fca90e38aaf5", name: "Notch" },
      data: { request_id: "req-1", turn: 2, results: [{ type: "command", ok: false, message: "Unknown item" }] },
    });
    expect(parseModMessage(raw).ok).toBe(true);
  });
});

describe("wizard lookups", () => {
  const lookup = { type: "wizard.lookup", request_id: "req-1", turn: 1, call_id: "toolu_1", tool: "find_structure", args: { structure: "village" } };

  test("wizard.lookup is strict, and its args must fit the tool", () => {
    expect(backendToModSchema.safeParse(lookup).success).toBe(true);
    expect(backendToModSchema.safeParse({ ...lookup, tool: "world_info", args: {} }).success).toBe(true);
    expect(backendToModSchema.safeParse({ ...lookup, args: { structure: "seed" } }).success).toBe(false);
    expect(backendToModSchema.safeParse({ ...lookup, args: { structure: "village", extra: 1 } }).success).toBe(false);
    expect(backendToModSchema.safeParse({ ...lookup, tool: "find_seed" }).success).toBe(false);
    expect(backendToModSchema.safeParse({ ...lookup, tool: "recent_activity", args: { minutes: 90 } }).success).toBe(false);
    expect(backendToModSchema.safeParse({ ...lookup, extra: true }).success).toBe(false);
  });

  test("wizard.lookup_result parses from the mod", () => {
    const raw = JSON.stringify({
      v: 1,
      type: "wizard.lookup_result",
      timestamp: "2026-11-13T09:41:07.123Z",
      player: { uuid: "069a79f4-44e9-4726-a5be-fca90e38aaf5", name: "Notch" },
      data: { request_id: "req-1", turn: 1, call_id: "toolu_1", ok: true, result: "A village at x=120, z=-340, 410 blocks north-east of Notch." },
    });
    expect(parseModMessage(raw).ok).toBe(true);
  });
});

describe("wizard senses", () => {
  test("wizard.observe parses from the mod", () => {
    const raw = JSON.stringify({
      v: 1,
      type: "wizard.observe",
      timestamp: "2026-11-13T09:41:07.123Z",
      player: { uuid: "069a79f4-44e9-4726-a5be-fca90e38aaf5", name: "Notch" },
      data: { request_id: "req-1", turn: 3, kind: "attacked", detail: "Notch is attacked by a zombie, 4 hearts left", hostiles: 2 },
    });
    expect(parseModMessage(raw).ok).toBe(true);
    expect(parseModMessage(raw.replace("attacked\"", "bored\"")).ok).toBe(false);
  });
});
