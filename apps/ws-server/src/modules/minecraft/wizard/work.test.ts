import { describe, expect, test } from "bun:test";
import { backendToModSchema } from "@repo/schemas/minecraft/bridge";
import { ASK_TOOL_NAME, MAX_SKILLS_PER_ROUND, MAX_WAIT_SECONDS, SAY_TOOL_NAME, WAIT_TOOL_NAME, MAX_WORK_ASKS, MAX_WORK_ROUNDS, runWork, SKILL_TOOLS, toActions, workOf, WORK_PROMPT, WORK_TOOLS, type SendTurn, type WizardSkillRun } from "./brain";
import { SKILL_TIMEOUT_MS } from "./director";
import { GUIDE_NAMES, GUIDES, parseGuide } from "./guides";

const msg = (stop_reason: string, content: unknown[]) => ({ stop_reason, content }) as any;
const use = (id: string, name: string, input: unknown) => ({ type: "tool_use", id, name, input });
const ORDER = { goal: "build a small hut", for: "Jochemwhite_" };

describe("wizard work", () => {
  test("a work action is his own order: its goal is kept, and it never goes to the mod", () => {
    const loose = [{ type: "work" as const, goal: "  build a <b>hut</b>\nnext to me " }, { type: "spell" as const, id: "glow" as const }];
    expect(workOf(loose)).toBe("build a bhut/b next to me");
    expect(toActions(loose)).toEqual([{ type: "spell", id: "glow" }]);
    expect(workOf([{ type: "leave" as const }])).toBeUndefined();
  });

  test("every skill is a tool the mod's wire schema takes", () => {
    expect(SKILL_TOOLS.map((t) => t.name)).toEqual(["scan", "find", "inventory", "go_to", "dig", "place", "use", "pickup", "give", "gather", "craft", "smelt", "hunt", "discard", "open", "take", "put"]);
    const sent = { type: "wizard.skill", request_id: "r1", call_id: "skill-1", skill: "place", args: { block: "oak_planks", x: 1, y: 64, z: -3 }, for_player: "Jochemwhite_" };
    expect(backendToModSchema.safeParse(sent).success).toBe(true);
    expect(backendToModSchema.safeParse({ ...sent, args: { block: "oak_planks" } }).success).toBe(false);
    expect(backendToModSchema.safeParse({ type: "wizard.work_done", request_id: "r1", ok: true, report: "Built it." }).success).toBe(true);
    // The errands: what to get or make, and how many (smelting is slow, so fewer)
    for (const skill of ["gather", "craft", "smelt"]) {
      expect(backendToModSchema.safeParse({ ...sent, skill, args: { item: "cobblestone", count: 16 } }).success).toBe(true);
      expect(backendToModSchema.safeParse({ ...sent, skill, args: { count: 2 } }).success).toBe(false);
    }
    expect(backendToModSchema.safeParse({ ...sent, skill: "gather", args: { item: "cobblestone", count: 64 } }).success).toBe(true);
    expect(backendToModSchema.safeParse({ ...sent, skill: "smelt", args: { item: "iron_ingot", count: 17 } }).success).toBe(false);
    expect(backendToModSchema.safeParse({ ...sent, skill: "hunt", args: { animal: "cow", count: 3 } }).success).toBe(true);
    expect(backendToModSchema.safeParse({ ...sent, skill: "hunt", args: { animal: "cow", count: 17 } }).success).toBe(false);
  });

  test("containers: open by position, take and put an item, a furnace's part by name", () => {
    const sent = { type: "wizard.skill", request_id: "r1", call_id: "skill-1", for_player: "Jochemwhite_" };
    const ok = (skill: string, args: object) => backendToModSchema.safeParse({ ...sent, skill, args }).success;
    expect(ok("open", { x: 1, y: 64, z: 2 })).toBe(true);
    expect(ok("open", { x: 1, y: 64 })).toBe(false);
    expect(ok("take", { x: 1, y: 64, z: 2 })).toBe(true);
    expect(ok("take", { x: 1, y: 64, z: 2, item: "iron_ingot", count: 10, slot: "output" })).toBe(true);
    expect(ok("put", { x: 1, y: 64, z: 2, item: "raw_iron", slot: "input" })).toBe(true);
    expect(ok("put", { x: 1, y: 64, z: 2 })).toBe(false);
    expect(ok("put", { x: 1, y: 64, z: 2, item: "coal", slot: "lid" })).toBe(false);
    expect(WORK_TOOLS.map((t) => t.name)).toContain(ASK_TOOL_NAME);
    expect(backendToModSchema.safeParse({ type: "wizard.work_ask", request_id: "r1", question: "May I use the 40 cobblestone in your chest?", player: "Jochemwhite_" }).success).toBe(true);
    expect(backendToModSchema.safeParse({ type: "wizard.work_ask", request_id: "r1", question: "" }).success).toBe(false);
  });

  test("a question waits for the answer, which goes back as its result; steps written after it are not done", async () => {
    const replies = [
      msg("tool_use", [use("t1", "open", { x: 1, y: 64, z: 2 }), use("t2", ASK_TOOL_NAME, { question: "May I use your cobblestone?" }), use("t3", "take", { x: 1, y: 64, z: 2, item: "cobblestone" })]),
      msg("end_turn", [{ type: "text", text: "Asked first." }]),
    ];
    const sent: any[][] = [];
    const ran: string[] = [];
    const asked: unknown[] = [];
    await runWork(async (m) => (sent.push(m), replies.shift()!), ORDER, async (name) => (ran.push(name), { ok: true, text: "done" }), {
      ask: async (question, player) => (asked.push([question, player, [...ran]]), 'Jochemwhite_ answered: "ja prima"'),
    });
    // Asked after the open (in line with the steps), of the player the work is for
    expect(asked).toEqual([["May I use your cobblestone?", "Jochemwhite_", ["open"]]]);
    expect(ran).toEqual(["open"]);
    const results = sent[1]!.at(-1).content.filter((b: any) => b.type === "tool_result");
    expect(results[1].content).toBe('Jochemwhite_ answered: "ja prima"');
    expect(String(results[2].content)).toStartWith("not done: it came after your question");
  });

  test("wait holds the steps after it, in line, and costs no step", async () => {
    const replies = [
      msg("tool_use", [use("t1", "put", { x: 1, y: 64, z: 2, item: "porkchop" }), use("t2", WAIT_TOOL_NAME, { seconds: 1 }), use("t3", "take", { x: 1, y: 64, z: 2, slot: "output" })]),
      msg("end_turn", [{ type: "text", text: "Cooked." }]),
    ];
    const sent: any[][] = [];
    const ran: [string, number][] = [];
    const start = Date.now();
    await runWork(async (m) => (sent.push(m), replies.shift()!), ORDER, async (name) => (ran.push([name, Date.now() - start]), { ok: true, text: "done" }));
    expect(ran.map(([name]) => name)).toEqual(["put", "take"]);
    expect(ran[1]![1] - ran[0]![1]).toBeGreaterThanOrEqual(950);
    const results = sent[1]!.at(-1).content.filter((b: any) => b.type === "tool_result");
    expect(results[1].content).toBe("waited 1 seconds");
    expect(WORK_TOOLS.map((t) => t.name)).toContain(WAIT_TOOL_NAME);
    expect(MAX_WAIT_SECONDS).toBeLessThanOrEqual(60);
  });

  test("say speaks a line in order without waiting, one a turn", async () => {
    const replies = [
      msg("tool_use", [use("t1", SAY_TOOL_NAME, { text: "Now, where do the cows hide?" }), use("t2", "scan", {}), use("t3", SAY_TOOL_NAME, { text: "Again!" })]),
      msg("end_turn", [{ type: "text", text: "Looked." }]),
    ];
    const sent: any[][] = [];
    const order: string[] = [];
    await runWork(async (m) => (sent.push(m), replies.shift()!), ORDER, async (name) => (order.push(name), { ok: true, text: "done" }), {
      say: (text) => (order.push(`say:${text}`), "said"),
    });
    expect(order).toEqual(["say:Now, where do the cows hide?", "scan"]);
    const results = sent[1]!.at(-1).content.filter((b: any) => b.type === "tool_result");
    expect(results[0].content).toBe("said");
    expect(String(results[2].content)).toStartWith("not said: one line a turn");
    expect(backendToModSchema.safeParse({ type: "wizard.work_say", v: 1, request_id: "r1", text: "Cows!", stream_id: "r1:w1" }).success).toBe(true);
  });

  test("questions are limited, and without anyone to ask the work decides by itself", async () => {
    const askUse = (id: string) => use(id, ASK_TOOL_NAME, { question: "Pockets or chest?" });
    const replies = [
      ...Array.from({ length: MAX_WORK_ASKS + 1 }, (_, i) => msg("tool_use", [askUse(`a${i}`)])),
      msg("end_turn", [{ type: "text", text: "Kept it." }]),
    ];
    const sent: any[][] = [];
    let asks = 0;
    await runWork(async (m) => (sent.push(m), replies.shift()!), ORDER, async () => ({ ok: true, text: "done" }), { ask: async () => (asks++, "nobody answered") });
    expect(asks).toBe(MAX_WORK_ASKS);
    expect(String(sent[MAX_WORK_ASKS + 1]!.at(-1).content[0].content)).toStartWith("not asked:");
    const none = [msg("tool_use", [askUse("n1")]), msg("end_turn", [{ type: "text", text: "Kept it." }])];
    const sentNone: any[][] = [];
    await runWork(async (m) => (sentNone.push(m), none.shift()!), ORDER, async () => ({ ok: true, text: "done" }));
    expect(String(sentNone[1]!.at(-1).content[0].content)).toStartWith("there is nobody to ask");
  });

  test("an errand may take minutes: the brain waits longer for gather and smelt than for one block", () => {
    expect(SKILL_TIMEOUT_MS.gather!).toBeGreaterThan(180_000);
    expect(SKILL_TIMEOUT_MS.smelt!).toBeGreaterThan(20_000 + 16 * 10_000);
    // A dig may bore through up to 16 blocks of rock first (the mod allows it 90 s)
    expect(SKILL_TIMEOUT_MS.dig!).toBeGreaterThan(90_000);
    expect(SKILL_TIMEOUT_MS.place).toBeUndefined();
    expect(SKILL_TIMEOUT_MS.default).toBe(90_000);
  });

  test("skills run one after another, their results go back, and his last words are the report", async () => {
    const calls: any[][] = [];
    const replies = [
      msg("tool_use", [use("t1", "scan", {}), use("t2", "place", { block: "oak_planks", x: 1, y: 64, z: 2 })]),
      msg("end_turn", [{ type: "text", text: "Placed one plank\nnext to Jochemwhite_." }]),
    ];
    const send: SendTurn = async (messages) => (calls.push(messages), replies.shift()!);
    const ran: unknown[] = [];
    const skill: WizardSkillRun = async (name, args) => (ran.push([name, args]), name === "place" ? { ok: false, text: "nothing to place it against" } : { ok: true, text: "You stand at 0 64 0." });
    const outcome = await runWork(send, ORDER, skill);
    expect(ran).toEqual([["scan", {}], ["place", { block: "oak_planks", x: 1, y: 64, z: 2 }]]);
    expect(outcome).toEqual({ report: "Placed one plank next to Jochemwhite_.", ok: true, interrupted: false, rounds: 2, skills: 2 });
    expect(calls[0]![0].content).toContain("<goal>build a small hut</goal>");
    // The newest block carries the cache breakpoint; a failed skill is an error result
    expect(calls[1]!.at(-1).content).toEqual([
      { type: "tool_result", tool_use_id: "t1", content: "You stand at 0 64 0." },
      { type: "tool_result", tool_use_id: "t2", content: "nothing to place it against", is_error: true, cache_control: { type: "ephemeral" } },
    ]);
  });

  test("wrong input never reaches his body, and a turn runs a limited number of skills", async () => {
    const many = Array.from({ length: MAX_SKILLS_PER_ROUND + 2 }, (_, i) => use(`d${i}`, "dig", { x: i, y: 64, z: 0 }));
    const replies = [msg("tool_use", [use("t1", "dig", { x: 1.5, y: 64, z: 0 }), use("t2", "fly", {}), ...many]), msg("end_turn", [{ type: "text", text: "Done." }])];
    const sent: any[][] = [];
    let ran = 0;
    await runWork(async (m) => (sent.push(m), replies.shift()!), ORDER, async () => (ran++, { ok: true, text: "dug" }));
    expect(ran).toBe(MAX_SKILLS_PER_ROUND);
    const results = sent[1]!.at(-1).content.filter((b: any) => b.type === "tool_result");
    expect(results.filter((r: any) => r.is_error).length).toBe(4);
  });

  test("a skill starts as soon as its call is written, while the answer is still coming; each runs once, in order", async () => {
    const log: string[] = [];
    const first = [use("t1", "dig", { x: 1, y: 64, z: 0 }), use("t2", "dig", { x: 2, y: 64, z: 0 })];
    let round = 0;
    const send: SendTurn = async (_m, _choice, onUse) => {
      if (round++ > 0) return msg("end_turn", [{ type: "text", text: "Dug two." }]);
      onUse!(first[0] as any);
      await new Promise((r) => setTimeout(r, 20));
      log.push("still writing");
      onUse!(first[1] as any);
      await new Promise((r) => setTimeout(r, 20));
      log.push("answer complete");
      return msg("tool_use", first);
    };
    const outcome = await runWork(send, ORDER, async (_s, args) => (log.push(`dig ${args.x}`), { ok: true, text: "dug" }));
    expect(log).toEqual(["dig 1", "still writing", "dig 2", "answer complete"]);
    expect(outcome).toMatchObject({ ok: true, skills: 2, rounds: 2 });
  });

  test("three failed steps in a row and the rest of the turn is not tried", async () => {
    const digs = Array.from({ length: 6 }, (_, i) => use(`d${i}`, "dig", { x: i, y: 60, z: 0 }));
    const replies = [msg("tool_use", digs), msg("end_turn", [{ type: "text", text: "No way down." }])];
    const sent: any[][] = [];
    let ran = 0;
    await runWork(async (m) => (sent.push(m), replies.shift()!), ORDER, async (_s, args) => (ran++, args.x === 0 ? { ok: true, text: "dug" } : { ok: false, text: "you could not get within reach" }));
    expect(ran).toBe(4);
    const results = sent[1]!.at(-1).content.filter((b: any) => b.type === "tool_result");
    expect(results.map((r: any) => String(r.content).slice(0, 9))).toEqual(["dug", "you could", "you could", "you could", "not tried", "not tried"]);
  });

  test("the very same step that failed twice is not tried again, also in a later turn", async () => {
    const wall = { block: "cobblestone", x: 502, y: 70, z: -161 };
    const replies = [
      msg("tool_use", [use("a1", "place", wall), use("a2", "place", { ...wall, z: -162 }), use("a3", "place", wall)]),
      msg("tool_use", [use("b1", "place", wall), use("b2", "place", { ...wall, z: -163 })]),
      msg("end_turn", [{ type: "text", text: "Walls up, one gap." }]),
    ];
    const sent: any[][] = [];
    const ran: unknown[] = [];
    await runWork(async (m) => (sent.push(m), replies.shift()!), ORDER, async (_s, args) => (ran.push(args.z), args.z === -161 ? { ok: false, text: "a cow is in the way" } : { ok: true, text: "placed" }));
    // Tried twice (once each turn would also count), then refused without reaching his body
    expect(ran).toEqual([-161, -162, -161, -163]);
    const second = sent[2]!.at(-1).content.filter((b: any) => b.type === "tool_result");
    expect(String(second[0].content)).toStartWith("not tried: this exact step failed 2 times already (last: a cow is in the way)");
    expect(second[1].content).toBe("placed");
  });

  test("an interrupted skill ends the work there: the rest is not tried", async () => {
    const replies = [msg("tool_use", [use("t1", "dig", { x: 1, y: 64, z: 0 }), use("t2", "dig", { x: 2, y: 64, z: 0 })])];
    let ran = 0;
    const outcome = await runWork(async () => replies.shift()!, ORDER, async () => (ran++, { ok: false, text: "you stopped: something else came up", interrupted: true }));
    expect(ran).toBe(1);
    expect(outcome).toMatchObject({ ok: false, interrupted: true, skills: 1 });
  });

  test("out of turns, he must report; out of thinking for the hour, he stops", async () => {
    const choices: unknown[] = [];
    const send: SendTurn = async (_m, choice) => (choices.push(choice), choice ? msg("end_turn", [{ type: "text", text: "Half a wall." }]) : msg("tool_use", [use("t", "inventory", {})]));
    const outcome = await runWork(send, ORDER, async () => ({ ok: true, text: "nothing" }));
    expect(choices.length).toBe(MAX_WORK_ROUNDS + 1);
    expect(choices.at(-1)).toEqual({ type: "none" });
    expect(outcome).toMatchObject({ report: "Half a wall.", ok: false, interrupted: false });

    let sends = 0;
    const capped = await runWork(async () => (sends++, msg("end_turn", [])), ORDER, async () => ({ ok: true, text: "" }), { mayContinue: () => false });
    expect(sends).toBe(0);
    expect(capped).toMatchObject({ ok: false, interrupted: false, skills: 0 });
  });

  test("guides are read in ws-server at once: they never reach his body and cost no step", async () => {
    expect(WORK_TOOLS.at(-1)!.name).toBe("read_guide");
    for (const name of GUIDE_NAMES) expect(WORK_TOOLS.at(-1)!.description).toContain(`- ${name}: `);
    const replies = [
      msg("tool_use", [use("g1", "read_guide", { name: "mine" }), use("t1", "scan", {}), use("g2", "read_guide", { name: "mine" }), use("g3", "read_guide", { name: "castle" })]),
      msg("end_turn", [{ type: "text", text: "Built it." }]),
    ];
    const sent: any[][] = [];
    const ran: string[] = [];
    const outcome = await runWork(async (m) => (sent.push(m), replies.shift()!), ORDER, async (name) => (ran.push(name), { ok: true, text: "You stand at 0 64 0." }));
    expect(ran).toEqual(["scan"]);
    expect(outcome).toMatchObject({ ok: true, skills: 1 });
    const results = sent[1]!.at(-1).content;
    expect(results[0].content).toBe(GUIDES.get("mine")!.text);
    expect(results[1].content).toBe("You stand at 0 64 0.");
    expect(results[2].content).toContain("already");
    expect(results[3]).toMatchObject({ is_error: true });
    expect(String(results[3].content)).toContain(GUIDE_NAMES.join(", "));
  });

  test("the how-to of each kind of job lives in its guide, not in the work prompt", () => {
    expect(WORK_PROMPT).toContain("read_guide");
    expect(WORK_PROMPT).not.toContain("three blocks must be open");
    expect(GUIDES.get("dig")!.text).toContain("three blocks must be open");
    expect(WORK_PROMPT).not.toContain("crafting_table within 16");
    expect(GUIDES.get("craft")!.text).toContain("crafting_table within 16");
  });

  test("each guide is its own folder: guides/<name>/SKILL.md, frontmatter first; a broken one stops the start", () => {
    expect(GUIDE_NAMES).toEqual(["chests", "craft", "dig", "farm", "hunt", "mine"]);
    expect(parseGuide("farm", "---\nname: farm\ndescription: farming: seeds, soil\n---\n\n# Farming\n- till\n")).toEqual({ name: "farm", description: "farming: seeds, soil", text: "# Farming\n- till" });
    expect(() => parseGuide("farm", "# Farming")).toThrow("frontmatter");
    expect(() => parseGuide("farm", "---\nname: build\ndescription: x\n---\ntext")).toThrow("name must be");
    expect(() => parseGuide("farm", "---\nname: farm\n---\ntext")).toThrow("description");
  });
});
