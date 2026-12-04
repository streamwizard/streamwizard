import { describe, expect, test } from "bun:test";
import { backendToModSchema, modToBackendSchema } from "@repo/schemas/minecraft/bridge";
import { runWork, WORK_TEST_NOTE, type WizardWorkTurn } from "./brain";
import { debugLine, summarizeSteps } from "./director";
import { checkCommand, fairActions, FOOD_PER_VISIT } from "./fairness";

const play = { foodLeft: FOOD_PER_VISIT, mayStrike: true, placesLeft: 0 };

describe("wizard test mode", () => {
  test("the mod's wizard.mode message is part of the wire schema", () => {
    const base = { v: 1, timestamp: new Date().toISOString(), type: "wizard.mode" };
    expect(modToBackendSchema.safeParse({ ...base, test_mode: true }).success).toBe(true);
    expect(modToBackendSchema.safeParse({ ...base, test_mode: "yes" }).success).toBe(false);
  });

  test("gifts have no limits, but only give is opened up: other commands keep their rules", () => {
    expect(checkCommand("give Jochemwhite_ diamond 64").ok).toBe(false);
    expect(checkCommand("give Jochemwhite_ diamond 64", 0, true).ok).toBe(true);
    expect(checkCommand("execute at Jochemwhite_ run give Jochemwhite_ iron_chestplate 1", 0, true).ok).toBe(true);
    expect(checkCommand("give @a diamond 1", 0, true).ok).toBe(false);
    expect(checkCommand("gamerule keepInventory true", 0, true).ok).toBe(false);
  });

  test("no fights and no furniture limit; the same actions outside test mode are held to fair play", () => {
    const actions = [
      { type: "attack" as const, style: "melee" as const, seconds: 10 },
      { type: "place" as const, block: "furnace" as const },
      { type: "command" as const, command: "give Jochemwhite_ netherite_sword 1" },
    ];
    const tested = fairActions(actions as any, { ...play, test: true });
    expect(tested.actions.map((a) => a.type)).toEqual(["place", "command"]);
    expect(tested.refused.map((r) => r.message)).toEqual(["refused: test mode: no fights; stay calm and do what is asked"]);
    const live = fairActions(actions as any, play);
    expect(live.actions.map((a) => a.type)).toEqual(["attack"]);
  });

  test("debug lines: what he decided, his plan per turn, errands and what went wrong; plain steps stay out", () => {
    const base = { serverId: "smp", requestId: "r1", viewer: "v", turn: 2 };
    expect(debugLine({ ...base, stage: "answered", actions: [{ type: "command", command: "give Jochemwhite_ bread 4" }, { type: "place", block: "furnace" }] as any, temper: "calm" })).toBe(
      "decided: /give Jochemwhite_ bread 4; place furnace",
    );
    expect(debugLine({ ...base, stage: "answered", actions: [] })).toBeNull();
    expect(debugLine({ ...base, stage: "skill", detail: "place(block=cobblestone, x=1, y=2, z=3) ok: placed" })).toBeNull();
    expect(debugLine({ ...base, stage: "skill", detail: "place(block=cobblestone, x=1, y=2, z=3) failed: a cow is in the way" })).toStartWith("step place(");
    expect(debugLine({ ...base, stage: "skill", detail: "gather(item=cobblestone, count=52) ok: gathered 52" })).toStartWith("step gather(");
    expect(debugLine({ ...base, stage: "results", results: [{ type: "attack", ok: false, message: "refused: no" }] })).toBe("refused/failed: attack (refused: no)");
    expect(summarizeSteps(["place cobblestone 1 2 3", "place cobblestone 1 2 4", "place oak_door 1 2 5", "scan"])).toBe("place cobblestone ×2, place oak_door, scan");
    expect(backendToModSchema.safeParse({ type: "wizard.debug", request_id: "r1", text: "work turn 1" }).success).toBe(true);
  });

  test("each work turn reports its plan text and steps to the watcher", async () => {
    const msg = (stop_reason: string, content: unknown[]) => ({ stop_reason, content }) as any;
    const replies = [
      msg("tool_use", [{ type: "text", text: "Walls first,\nthen the roof." }, { type: "tool_use", id: "t1", name: "gather", input: { item: "cobblestone", count: 40 } }]),
      msg("end_turn", [{ type: "text", text: "Done." }]),
    ];
    const turns: WizardWorkTurn[] = [];
    await runWork(async () => replies.shift()!, { goal: "hut", testMode: true }, async () => ({ ok: true, text: "ok" }), { onTurn: (t) => turns.push(t) });
    expect(turns).toEqual([{ round: 1, plan: "Walls first, then the roof.", steps: ["gather cobblestone 40"] }]);
    expect(WORK_TEST_NOTE).toContain("Begin every turn with one short plain sentence");
  });
});
