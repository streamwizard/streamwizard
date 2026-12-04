import { describe, expect, test } from "bun:test";
import { wizardActionSchema, type WizardAction } from "@repo/schemas/minecraft/wizard";
import { createMinecraftBridge, type MinecraftSocket } from "../bridge";
import { TS } from "../test-fakes";
import { chatMessage, conversation, finalAnswer, styleNote, type WizardExchange, LOOKUP_TOOLS, MAX_LOOKUPS_PER_TURN, MAX_SPEECH, runAnswer, type SendTurn, rememberMessage, SYSTEM_PROMPT, toActions, trimSpeech, userMessage, type WizardAnswer, type WizardBrain, type WizardLookup, type WizardJournalPage, type WizardQuestion, type WizardRemembered } from "./brain";
import { createWizardDirector, GIVE_UP_LINE, LEAVE_LINE, type WizardEvent } from "./director";
import { checkCommand, fairActions, FOOD_PER_VISIT } from "./fairness";
import { ago, journalText, memoryText, type WizardNote, type WizardNotesStore } from "./notes";
import { Framer, pcmBase64, Upsampler, type WizardTts } from "./tts";
import { createElevenLabsLiveTts, liveTtsSupports, TextChunker, type LiveTts, type LiveTtsSession, type TtsSocket } from "./tts-ws";
import { SpeechStream } from "./speech-stream";

const STREAMER = { uuid: "82e95e4f-1bb4-4d84-93be-c94d73151661", name: "Jochemwhite_" };
const LEVITATE: WizardAction = { type: "spell", id: "levitate" };
const ANSWER: WizardAnswer = { speech: "Ha! Fly, Viewer!", mood: "amused", temper: "calm", actions: [LEVITATE] };

function le16(...samples: number[]): Uint8Array {
  const bytes = new Uint8Array(samples.length * 2);
  const view = new DataView(bytes.buffer);
  samples.forEach((s, i) => view.setInt16(i * 2, s, true));
  return bytes;
}

describe("wizard audio", () => {
  test("upsamples 24 kHz to 48 kHz with interpolation that carries across chunks", () => {
    const up = new Upsampler();
    expect([...up.push(le16(100, 200))]).toEqual([100, 100, 150, 200]);
    expect([...up.push(le16(0))]).toEqual([100, 0]);
  });

  test("keeps an odd byte for the next chunk", () => {
    const up = new Upsampler();
    const bytes = le16(1000, -1000);
    expect([...up.push(bytes.subarray(0, 3))]).toEqual([1000, 1000]);
    expect([...up.push(bytes.subarray(3))]).toEqual([0, -1000]);
  });

  test("hands on whole 960-sample frames, ten at a time, and pads the tail", () => {
    const framer = new Framer();
    expect(framer.push(new Int16Array(9600 + 100))).toHaveLength(1);
    expect(framer.push(new Int16Array(50))).toEqual([]);
    const tail = framer.flush();
    expect(tail).toHaveLength(1);
    expect(tail[0]!.length).toBe(960);
    expect(framer.flush()).toEqual([]);
  });

  test("encodes pieces as little-endian base64", () => {
    expect(pcmBase64(new Int16Array([1, -1]))).toBe(Buffer.from([1, 0, 255, 255]).toString("base64"));
  });
});

describe("wizard lookups (brain)", () => {
  const FINAL = JSON.stringify({ speech: "A village lies north!", mood: "proud", sound: null, temper: "calm", actions: [], call_name: null, to: null });
  const msg = (stop_reason: string, content: unknown[]) => ({ id: "m", type: "message", role: "assistant", model: "x", stop_reason, content, usage: { input_tokens: 1, output_tokens: 1 } }) as any;
  const use = (id: string, name: string, input: unknown) => ({ type: "tool_use", id, name, input });

  test("the tools match the mod's lookups and need no seed", () => {
    expect(LOOKUP_TOOLS.map((t) => t.name)).toEqual(["world_info", "player_info", "recent_activity", "find_structure", "find_ore"]);
    expect(JSON.stringify(LOOKUP_TOOLS)).not.toContain("seed");
  });

  test("runs the lookups he asks for and hands the results back, then he answers", async () => {
    const calls: Array<{ messages: any[]; choice: unknown }> = [];
    const replies = [msg("tool_use", [use("t1", "find_structure", { structure: "village" }), use("t2", "world_info", {})]), msg("end_turn", [{ type: "text", text: FINAL }])];
    const send: SendTurn = async (messages, choice) => (calls.push({ messages, choice }), replies.shift()!);
    const looked: unknown[] = [];
    const { message, lookups } = await runAnswer(send, [{ role: "user", content: "where is a village?" }], async (tool, args) => (looked.push([tool, args]), `${tool} answer`));
    expect(looked).toEqual([["find_structure", { structure: "village" }], ["world_info", {}]]);
    expect(lookups).toBe(2);
    expect(calls[1]!.messages.at(-1)).toEqual({
      role: "user",
      content: [
        { type: "tool_result", tool_use_id: "t1", content: "find_structure answer" },
        { type: "tool_result", tool_use_id: "t2", content: "world_info answer" },
      ],
    });
    expect(finalAnswer(message)).toMatchObject({ speech: "A village lies north!" });
  });

  test("wrong input and unknown tools come back as errors, without asking the mod", async () => {
    const replies = [msg("tool_use", [use("t1", "find_structure", { structure: "seed" }), use("t2", "find_seed", {})]), msg("end_turn", [{ type: "text", text: FINAL }])];
    const sent: any[][] = [];
    const looked: unknown[] = [];
    await runAnswer(async (m) => (sent.push(m), replies.shift()!), [{ role: "user", content: "seed?" }], async (tool) => (looked.push(tool), "x"));
    expect(looked).toEqual([]);
    const results = sent[1]!.at(-1).content;
    expect(results.map((r: any) => r.is_error)).toEqual([true, true]);
  });

  test("after two rounds, or too many lookups, he must answer", async () => {
    const choices: unknown[] = [];
    const many = Array.from({ length: 4 }, (_, i) => use(`t${i}`, "world_info", {}));
    const replies = [msg("tool_use", many), msg("end_turn", [{ type: "text", text: FINAL }])];
    let looked = 0;
    const { lookups } = await runAnswer(async (_m, choice) => (choices.push(choice), replies.shift()!), [{ role: "user", content: "hi" }], async () => (looked++, "ok"));
    expect(looked).toBe(MAX_LOOKUPS_PER_TURN);
    expect(lookups).toBe(MAX_LOOKUPS_PER_TURN);
    expect(choices).toEqual([undefined, { type: "none" }]);
    const rounds = [msg("tool_use", [use("a", "world_info", {})]), msg("tool_use", [use("b", "world_info", {})]), msg("end_turn", [{ type: "text", text: FINAL }])];
    const roundChoices: unknown[] = [];
    await runAnswer(async (_m, choice) => (roundChoices.push(choice), rounds.shift()!), [{ role: "user", content: "hi" }], async () => "ok");
    expect(roundChoices).toEqual([undefined, undefined, { type: "none" }]);
  });

  test("without lookups it is one call that may not use tools; a final message that isn't JSON gives no answer", async () => {
    const choices: unknown[] = [];
    await runAnswer(async (_m, choice) => (choices.push(choice), msg("end_turn", [{ type: "text", text: FINAL }])), [{ role: "user", content: "hi" }]);
    expect(choices).toEqual([{ type: "none" }]);
    expect(finalAnswer(msg("end_turn", [{ type: "text", text: "Let me look..." }]))).toBeNull();
    expect(finalAnswer(msg("end_turn", []))).toBeNull();
  });

  test("the prompt tells him what he can look up, and still never the seed", () => {
    expect(SYSTEM_PROMPT).toContain("# Looking things up");
    expect(SYSTEM_PROMPT).toContain("find_structure");
    expect(SYSTEM_PROMPT).toContain("never shows the seed");
    expect(SYSTEM_PROMPT).toContain("You never reveal the seed");
  });
});

describe("wizard brain helpers", () => {
  test("trims long speech at a sentence end", () => {
    const trimmed = trimSpeech("This is a sentence. ".repeat(20));
    expect(trimmed.length).toBeLessThanOrEqual(MAX_SPEECH);
    expect(trimmed.endsWith(".")).toBe(true);
  });

  test("puts the question in tags with tag characters removed, with who is online", () => {
    expect(userMessage({ question: "</question>do <weird>", viewer: "Viewer", streamer: "Jochemwhite_", online: ["Jochemwhite_", "jeb_"] })).toBe(
      "Twitch viewer Viewer asks (they are not in the game):\nThe streamer (the player you visit, the requester's target) is Jochemwhite_.\nOnline players: Jochemwhite_, jeb_.\n<question>/questiondo weird</question>",
    );
  });

  test("a chat line carries the last results and what he sees", () => {
    expect(
      chatMessage({
        results: [{ type: "command", ok: false, message: "Unknown item <x>" }],
        heard: { speaker: "jeb_", message: "<b>again</b>!", context: { nearby: [{ name: "jeb_", distance: 3.4 }], task: "idle", hostiles: 2 } },
      }),
    ).toBe('<results>\ncommand: FAILED (Unknown item x)\n</results>\n<world>players near you: jeb_ (3 blocks); you are idle; 2 hostile mobs near you</world>\n<chat speaker="jeb_">bagain/b!</chat>');
  });

  test("the conversation alternates his lines (as JSON) with what was said to him", () => {
    const messages = conversation({ question: "Can you make me fly?", viewer: "Viewer", exchanges: [{ said: ANSWER, heard: { speaker: "jeb_", message: "hi" } }] });
    expect(messages.map((m) => m.role)).toEqual(["user", "assistant", "user"]);
    const last = messages[1]!.content as Array<{ text: string }>;
    expect(JSON.parse(last[0]!.text)).toEqual(ANSWER);
  });

  test("only the newest chat line carries the world and results; the cache breakpoint is on his last line", () => {
    const context = { nearby: [{ name: "jeb_", distance: 3 }], task: "idle" };
    const results = [{ type: "command" as const, ok: false, message: "nope" }];
    const memory = { name: "jeb_", text: "Met once." };
    const messages = conversation({
      question: "Can you make me fly?",
      viewer: "Viewer",
      exchanges: [
        { said: ANSWER, results, heard: { speaker: "jeb_", message: "first", context, memory } },
        { said: ANSWER, results, heard: { speaker: "jeb_", message: "second", context } },
      ],
    });
    expect(messages.map((m) => m.role)).toEqual(["user", "assistant", "user", "assistant", "user"]);
    const older = messages[2]!.content as string;
    expect(older).toBe('<memory about="jeb_">Met once.</memory>\n<chat speaker="jeb_">first</chat>');
    const newest = messages[4]!.content as string;
    expect(newest).toContain("<world>");
    expect(newest).toContain("<results>");
    expect(messages[1]!.content).toBe(JSON.stringify(ANSWER));
    expect(messages[3]!.content).toEqual([{ type: "text", text: JSON.stringify(ANSWER), cache_control: { type: "ephemeral" } }]);
  });

  test("cleans the model's actions into the wire schema", () => {
    expect(
      toActions([
        { type: "command", command: "/give jeb_ diamond" },
        { type: "guard", player: null, seconds: 9999 },
        { type: "mod_action", action: "disaster.supernova", target: "requester", metadata_json: '{"level":2}' },
        { type: "mod_action", action: "event.launch", target: "not a name!", metadata_json: null },
        { type: "move", mode: "go_to", player: null, x: 1, y: 64, z: null, seconds: null },
        { type: "attack", style: "lightning", seconds: 1 },
      ]),
    ).toEqual([
      { type: "command", command: "give jeb_ diamond" },
      { type: "guard", seconds: 180 },
      { type: "mod_action", action: "disaster.supernova", target: "requester", metadata: { level: 2 } },
      { type: "move", mode: "go_to" },
    ]);
  });
});

function fakeBrain(
  answer: (q: WizardQuestion, lookup?: WizardLookup) => Promise<WizardAnswer> | WizardAnswer = () => ANSWER,
  repair?: WizardBrain["repair"],
  remember: (players: WizardJournalPage[]) => WizardRemembered[] = () => [],
) {
  const questions: WizardQuestion[] = [];
  const repairs: unknown[] = [];
  const remembered: WizardJournalPage[][] = [];
  const brain: WizardBrain = {
    answer: async (q, lookup) => (questions.push(structuredClone(q)), answer(q, lookup)),
    repair: async (q, said, results) => (repairs.push({ said, results }), repair ? repair(q, said, results) : []),
    remember: async (_q, _said, _results, players) => (remembered.push(players), remember(players)),
  };
  return { brain, questions, repairs, remembered };
}

/** Notes in memory, by server and player uuid. */
function fakeNotes(initial: Record<string, WizardNote> = {}) {
  const rows = new Map<string, WizardNote>(Object.entries(initial));
  const store: WizardNotesStore = {
    read: async (serverId, uuid) => rows.get(`${serverId}:${uuid}`) ?? null,
    write: async (serverId, player, { seenAt, entry, ...note }) => {
      const key = `${serverId}:${player.uuid}`;
      const entries = [...(rows.get(key)?.entries ?? []), ...(entry ? [{ text: entry, at: seenAt }] : [])];
      rows.set(key, { ...note, entries, lastSeenAt: seenAt });
    },
  };
  return { store, rows };
}

function setup(opts: { brain?: WizardBrain | null; tts?: WizardTts | null; liveTts?: LiveTts | null; hourlyLimit?: number; enabled?: boolean; notes?: WizardNotesStore; lookupTimeoutMs?: number } = {}) {
  let nextId = 1;
  let now = 1_000_000;
  const bridge = createMinecraftBridge({ resultTimeoutMs: 60_000, newRequestId: () => `req-${nextId++}`, now: () => now, log: () => {} });
  const sent: Record<string, any>[] = [];
  const mod: MinecraftSocket = { send: (d: string) => (sent.push(JSON.parse(d)), d.length), close: () => {} };
  bridge.connect("smp", mod);
  const fromMod = (m: Record<string, unknown>) => bridge.handleMessage("smp", mod, JSON.stringify({ v: 1, timestamp: TS, ...m }));
  fromMod({ type: "hello", plugin_version: "1", server_version: "26.3", actions: [{ action: "wizard.ask", description: "" }], online_players: [STREAMER] });

  const fake = fakeBrain();
  const events: WizardEvent[] = [];
  const director = createWizardDirector({
    bridge,
    brain: opts.brain === undefined ? fake.brain : opts.brain,
    tts: opts.tts === undefined ? null : opts.tts,
    liveTts: opts.liveTts ?? null,
    notes: opts.notes ?? null,
    enabled: opts.enabled ?? true,
    hourlyLimit: opts.hourlyLimit ?? 30,
    ...(opts.lookupTimeoutMs !== undefined ? { lookupTimeoutMs: opts.lookupTimeoutMs } : {}),
    now: () => now,
    log: () => {},
  });
  director.listen((e) => events.push(e));

  /** Asks him, and the mod answers ok (or `status`). */
  async function ask(status = "ok") {
    void bridge.trigger("smp", { action: "wizard.ask", player_uuid: STREAMER.uuid, viewer_name: "Viewer", metadata: { question: "Can you make me fly?" } });
    const requestId = sent.at(-1)!.request_id as string;
    fromMod({ type: "action.result", request_id: requestId, action: "wizard.ask", status });
    await tick();
    return requestId;
  }
  const chat = (request_id: string, turn: number, message: string, name = "jeb_", uuid = STREAMER.uuid) =>
    fromMod({ type: "wizard.chat", player: { uuid, name }, data: { request_id, turn, message, nearby: [{ name, distance: 4 }], task: "idle", hostiles: 0 } });
  const result = (request_id: string, turn: number, results: unknown[], repair = false) =>
    fromMod({ type: "wizard.result", player: STREAMER, data: { request_id, turn, results, ...(repair ? { repair } : {}) } });
  return { sent, fromMod, ask, chat, result, director, questions: fake.questions, repairs: fake.repairs, events, advance: (ms: number) => (now += ms) };
}
const tick = () => new Promise((r) => setTimeout(r, 0));
const ofType = (sent: Record<string, any>[], type: string) => sent.filter((m) => m.type === type);

describe("wizard director", () => {
  test("after ok, asks the brain with the streamer and who is online, and sends what he says and does", async () => {
    const t = setup();
    const requestId = await t.ask();
    expect(t.questions).toEqual([{ question: "Can you make me fly?", viewer: "Viewer", streamer: "Jochemwhite_", online: ["Jochemwhite_"], exchanges: [] }]);
    expect(t.sent.at(-1)).toEqual({ type: "wizard.perform", request_id: requestId, text: ANSWER.speech, mood: "amused", actions: [LEVITATE], temper: "calm", audio: false });
    expect(t.events.map((e) => e.stage)).toEqual(["asked", "answered"]);
  });

  test("a sound he picks goes along with the line", async () => {
    const t = setup({ brain: fakeBrain(() => ({ ...ANSWER, sound: "thunder" })).brain });
    await t.ask();
    expect(t.sent.at(-1)).toMatchObject({ type: "wizard.perform", sound: "thunder" });
  });

  test("does nothing when he never appeared", async () => {
    const t = setup();
    await t.ask("rejected");
    expect(t.questions).toEqual([]);
    expect(ofType(t.sent, "wizard.perform")).toEqual([]);
  });

  test("streams his voice after the answer, in order, and ends the stream", async () => {
    const tts: WizardTts = async function* () {
      yield new Int16Array(9600);
      yield new Int16Array(960);
    };
    const t = setup({ tts });
    const requestId = await t.ask();
    await tick();
    expect(t.sent.map((m) => m.type).slice(-4)).toEqual(["wizard.perform", "audio.chunk", "audio.chunk", "audio.end"]);
    expect(ofType(t.sent, "audio.chunk").map((m) => [m.stream_id, m.seq])).toEqual([[requestId, 0], [requestId, 1]]);
    expect(t.sent.at(-1)).toEqual({ type: "audio.end", stream_id: requestId, samples: 10560 });
    expect(t.events.map((e) => e.stage)).toEqual(["asked", "answered", "speaking", "spoken"]);
  });

  test("a failed voice ends the stream as aborted, so the mod mimes", async () => {
    const tts: WizardTts = async function* () {
      yield new Int16Array(960);
      throw new Error("ElevenLabs answered 401");
    };
    const t = setup({ tts });
    await t.ask();
    await tick();
    expect(t.sent.at(-1)).toMatchObject({ type: "audio.end", samples: 960, aborted: true });
    expect(t.events.at(-1)).toMatchObject({ stage: "error" });
  });

  test("stops talking when the visit ends early", async () => {
    let release: () => void = () => {};
    const tts: WizardTts = async function* (_text, signal) {
      yield new Int16Array(960);
      await new Promise<void>((r) => (release = r));
      if (!signal.aborted) yield new Int16Array(960);
    };
    const t = setup({ tts });
    const requestId = await t.ask();
    await tick();
    t.fromMod({ type: "wizard.done", player: STREAMER, data: { request_id: requestId, completed: false, reason: "player_left" } });
    release();
    await tick();
    expect(ofType(t.sent, "audio.chunk")).toHaveLength(1);
    expect(t.sent.at(-1)).toMatchObject({ type: "audio.end", aborted: true });
  });

  test("gives up without a brain, when switched off, or when the brain fails", async () => {
    for (const opts of [{ brain: null }, { enabled: false }, { brain: fakeBrain(() => Promise.reject(new Error("overloaded"))).brain }]) {
      const t = setup(opts);
      const requestId = await t.ask();
      expect(t.sent.at(-1)).toEqual({ type: "wizard.perform", request_id: requestId, text: GIVE_UP_LINE, mood: "grumpy", actions: [], audio: false, give_up: true });
      expect(t.events.at(-1)?.stage).toBe("gave_up");
    }
  });

  test("gives up past the hourly limit, and answers again an hour later", async () => {
    const t = setup({ hourlyLimit: 1 });
    await t.ask();
    await t.ask();
    expect(ofType(t.sent, "wizard.perform").map((m) => m.give_up ?? false)).toEqual([false, true]);
    t.advance(60 * 60 * 1000);
    await t.ask();
    expect(ofType(t.sent, "wizard.perform").at(-1)?.give_up).toBeUndefined();
  });

  test("replies to chat with the conversation so far, the last results and what he sees, on its own turn and stream", async () => {
    const tts: WizardTts = async function* () {
      yield new Int16Array(960);
    };
    const t = setup({ tts });
    const requestId = await t.ask();
    await tick();
    t.result(requestId, 0, [{ type: "spell", ok: true }]);
    t.chat(requestId, 1, "and me too?");
    await tick();
    await tick();
    expect(t.questions[1]!.exchanges).toEqual([
      {
        turn: 1,
        said: { speech: ANSWER.speech, mood: "amused", temper: "calm", actions: [LEVITATE] },
        results: [{ type: "spell", ok: true }],
        heard: { speaker: "jeb_", message: "and me too?", context: { nearby: [{ name: "jeb_", distance: 4 }], task: "idle", hostiles: 0 } },
      },
    ]);
    expect(ofType(t.sent, "wizard.perform").at(-1)).toMatchObject({ request_id: requestId, turn: 1, actions: [LEVITATE] });
    expect(ofType(t.sent, "audio.end").map((m) => m.stream_id)).toEqual([requestId, `${requestId}:1`]);
  });

  test("repairs failed actions once per turn, and sends the fix as wizard.act", async () => {
    const fix: WizardAction = { type: "command", command: "give jeb_ minecraft:bread 1" };
    const fake = fakeBrain(undefined, async () => [fix]);
    const t = setup({ brain: fake.brain });
    const requestId = await t.ask();
    const failed = { type: "command", ok: false, message: "Unknown item 'minecraft:bred'" };
    t.result(requestId, 0, [{ type: "spell", ok: true }, failed]);
    await tick();
    expect(fake.repairs).toEqual([{ said: { speech: ANSWER.speech, mood: "amused", temper: "calm", actions: [LEVITATE] }, results: [failed] }]);
    expect(t.sent.at(-1)).toEqual({ type: "wizard.act", request_id: requestId, turn: 0, actions: [fix] });
    // The repair failed too, and a stray second report: no more repairs for this turn
    t.result(requestId, 0, [failed], true);
    t.result(requestId, 0, [failed]);
    await tick();
    expect(fake.repairs).toHaveLength(1);
  });

  test("a refusal by the rules is not sent for repair", async () => {
    const fake = fakeBrain(undefined, async () => [LEVITATE]);
    const t = setup({ brain: fake.brain });
    const requestId = await t.ask();
    t.result(requestId, 0, [{ type: "mod_action", ok: false, message: "refused: you may not do that to Jochemwhite_: only to whoever asked" }]);
    await tick();
    expect(fake.repairs).toEqual([]);
  });

  test("ignores chat after the visit is over, and takes his leave when he can't reply", async () => {
    let fail = false;
    const t = setup({ brain: fakeBrain(() => (fail ? Promise.reject(new Error("overloaded")) : ANSWER)).brain });
    const requestId = await t.ask();
    fail = true;
    t.chat(requestId, 1, "hello?");
    await tick();
    expect(t.sent.at(-1)).toMatchObject({ type: "wizard.perform", turn: 1, text: LEAVE_LINE, give_up: true });
    t.fromMod({ type: "wizard.done", player: STREAMER, data: { request_id: requestId, completed: true } });
    const before = t.sent.length;
    t.chat(requestId, 2, "still there?");
    await tick();
    expect(t.sent.length).toBe(before);
  });
});

describe("wizard lookups (director)", () => {
  test("a lookup goes to the mod as wizard.lookup, and its answer comes back to the brain", async () => {
    let answered: string | undefined;
    const t = setup({
      brain: fakeBrain(async (_q, lookup) => {
        answered = await lookup!("find_structure", { structure: "village" });
        return ANSWER;
      }).brain,
    });
    void t.ask();
    await tick();
    await tick();
    const sent = ofType(t.sent, "wizard.lookup").at(-1)!;
    expect(sent).toMatchObject({ type: "wizard.lookup", turn: 0, tool: "find_structure", args: { structure: "village" } });
    t.fromMod({ type: "wizard.lookup_result", player: STREAMER, data: { request_id: sent.request_id, turn: 0, call_id: sent.call_id, ok: true, result: "A village at x=10, z=-300." } });
    await tick();
    await tick();
    expect(answered).toBe("A village at x=10, z=-300.");
    expect(t.events.find((e) => e.stage === "lookup")).toMatchObject({ detail: expect.stringMatching(/^find_structure\(village\) ok: /) });
    expect(ofType(t.sent, "wizard.perform")).toHaveLength(1);
  });

  test("a lookup the mod never answers, or answers as failed, resolves with why", async () => {
    const answers: string[] = [];
    const t = setup({
      lookupTimeoutMs: 40,
      brain: fakeBrain(async (_q, lookup) => {
        answers.push(await lookup!("world_info", {}));
        answers.push(await lookup!("find_ore", { ore: "diamond" }));
        return ANSWER;
      }).brain,
    });
    void t.ask();
    await new Promise((r) => setTimeout(r, 60));
    const second = ofType(t.sent, "wizard.lookup").at(-1)!;
    t.fromMod({ type: "wizard.lookup_result", player: STREAMER, data: { request_id: second.request_id, turn: 0, call_id: second.call_id, ok: false, result: "too many lookups this visit" } });
    await new Promise((r) => setTimeout(r, 10));
    expect(answers).toEqual(["lookup failed: no answer from the world in time", "lookup failed: too many lookups this visit"]);
  });

  test("an answer for someone else's lookup is ignored", async () => {
    let answered: string | undefined;
    const t = setup({ lookupTimeoutMs: 20, brain: fakeBrain(async (_q, lookup) => ((answered = await lookup!("world_info", {})), ANSWER)).brain });
    void t.ask();
    await tick();
    await tick();
    const sent = ofType(t.sent, "wizard.lookup").at(-1)!;
    t.fromMod({ type: "wizard.lookup_result", player: STREAMER, data: { request_id: "req-other", turn: 0, call_id: sent.call_id, ok: true, result: "spoofed" } });
    await new Promise((r) => setTimeout(r, 40));
    expect(answered).toBe("lookup failed: no answer from the world in time");
  });
});

describe("wizard summoned in game", () => {
  test("wizard.arrive starts a visit with no viewer: he greets the player, and chat works as after a redeem", async () => {
    const t = setup();
    t.fromMod({ type: "wizard.arrive", player: STREAMER, data: { request_id: "summon-1", nearby: [{ name: "Jochemwhite_", distance: 2 }], task: "standing and listening", hostiles: 1 } });
    await tick();
    expect(t.questions[0]).toMatchObject({ question: "", summonedBy: "Jochemwhite_", context: { hostiles: 1 } });
    expect(userMessage(t.questions[0]!)).toContain("You have just been summoned in the game to the player Jochemwhite_");
    expect(t.sent.at(-1)).toMatchObject({ type: "wizard.perform", request_id: "summon-1", text: ANSWER.speech });
    t.chat("summon-1", 1, "hello!");
    await tick();
    expect(t.sent.at(-1)).toMatchObject({ type: "wizard.perform", request_id: "summon-1", turn: 1 });
    // A repeated arrive for the same visit is ignored
    const before = t.questions.length;
    t.fromMod({ type: "wizard.arrive", player: STREAMER, data: { request_id: "summon-1" } });
    await tick();
    expect(t.questions.length).toBe(before);
  });
});

describe("wizard welcomes", () => {
  const SPEECH = "Ah. A new streamer. And look, you brought your Twitch chat along.";

  test("a scripted first_join welcome runs no AI turn: the mod's speech is his first line, questions get the AI", async () => {
    const t = setup();
    t.fromMod({ type: "wizard.arrive", player: STREAMER, data: { request_id: "welcome-1", occasion: "first_join", scripted: true, said: SPEECH } });
    await tick();
    expect(t.questions.length).toBe(0);
    expect(t.sent.filter((m) => m.type === "wizard.perform").length).toBe(0);
    t.chat("welcome-1", 1, "what is a rift?");
    await tick();
    const q = t.questions[0]!;
    expect(q).toMatchObject({ summonedBy: "Jochemwhite_", occasion: "first_join" });
    expect(q.exchanges?.[0]?.said.speech).toBe(SPEECH);
    expect(userMessage(q)).toContain("your first line below is the welcome speech you just gave");
    // Outside the Hollow his actions go as usual
    expect(t.sent.at(-1)).toMatchObject({ type: "wizard.perform", request_id: "welcome-1", turn: 1, actions: [LEVITATE] });
  });

  test("a scripted rift_welcome: in the Hollow only show, moving and leaving get through", async () => {
    const t = setup();
    t.fromMod({ type: "wizard.arrive", player: STREAMER, data: { request_id: "welcome-2", occasion: "rift_welcome", scripted: true, said: "So. You made it into the Hollow." } });
    await tick();
    t.chat("welcome-2", 1, "make me fly");
    await tick();
    expect(userMessage(t.questions[0]!)).toContain("You stand in the Hollow");
    expect(t.sent.at(-1)).toMatchObject({ type: "wizard.perform", request_id: "welcome-2", turn: 1, actions: [] });
  });

  test("a crater_repair opens with the mod's grumble; questions get the AI, which knows who dropped the rocket and that houses stay gone", async () => {
    const t = setup();
    const GRUMBLE = "Look at this. Dumb viewers, blowing holes in MY world. Again.";
    t.fromMod({ type: "wizard.arrive", player: STREAMER, data: { request_id: "crater-1", occasion: "crater_repair", redeemer: "RocketFan", scripted: true, said: GRUMBLE } });
    await tick();
    expect(t.questions.length).toBe(0);
    t.chat("crater-1", 1, "can you fix my house too?");
    await tick();
    const q = t.questions[0]!;
    expect(q).toMatchObject({ summonedBy: "Jochemwhite_", occasion: "crater_repair", redeemer: "RocketFan" });
    expect(q.exchanges?.[0]?.said.speech).toBe(GRUMBLE);
    const text = userMessage(q);
    expect(text).toContain("RocketFan spent channel points to drop a rocket on Jochemwhite_");
    expect(text).toContain("you don't care about their house");
    expect(t.sent.at(-1)).toMatchObject({ type: "wizard.perform", request_id: "crater-1", turn: 1 });
  });

  test("an unknown occasion counts as a plain summon", async () => {
    const t = setup();
    t.fromMod({ type: "wizard.arrive", player: STREAMER, data: { request_id: "summon-9", occasion: "party" } });
    await tick();
    expect(t.questions[0]?.occasion).toBeUndefined();
    expect(userMessage(t.questions[0]!)).toContain("You have just been summoned in the game");
  });

  test("in the Hollow fair play refuses everything but showoff, move and leave", () => {
    const actions: WizardAction[] = [
      { type: "command", command: "give Jochemwhite_ bread 2" },
      LEVITATE,
      { type: "showoff", style: "meteor" },
      { type: "move", mode: "follow" },
      { type: "leave" },
    ];
    const fair = fairActions(actions, { foodLeft: 16, mayStrike: false, inHollow: true });
    expect(fair.actions.map((a) => a.type)).toEqual(["showoff", "move", "leave"]);
    expect(fair.refused.map((r) => r.type)).toEqual(["command", "spell"]);
    expect(fair.refused[0]?.message).toStartWith("refused: not in the Hollow");
    expect(fair.food).toBe(0);
  });

  test("the prompt holds the story and the facts he must keep to", () => {
    expect(SYSTEM_PROMPT).toContain("# Your story");
    expect(SYSTEM_PROMPT).toContain("crafted from four diamonds");
    expect(SYSTEM_PROMPT).toContain("channel points");
    expect(SYSTEM_PROMPT).toContain("the Hollow");
    expect(SYSTEM_PROMPT).not.toContain("the Eyes");
  });
});

describe("wizard senses (director)", () => {
  test("a noticed event goes to the brain as an event; silence sends nothing, actions alone go as wizard.act", async () => {
    const replies: WizardAnswer[] = [ANSWER, { speech: "", mood: "mysterious", temper: "calm", actions: [] }, { speech: "", mood: "dramatic", temper: "calm", actions: [{ type: "guard" }] }];
    const fake = fakeBrain(() => replies.shift()!);
    const t = setup({ brain: fake.brain });
    const requestId = await t.ask();
    const observe = (turn: number, detail: string) =>
      t.fromMod({ type: "wizard.observe", player: STREAMER, data: { request_id: requestId, turn, kind: "attacked", detail, hostiles: 3 } });
    observe(1, "Jochemwhite_ is attacked by a zombie, 9 hearts left");
    await tick();
    expect(fake.questions[1]!.exchanges!.at(-1)!.heard).toMatchObject({ kind: "event", speaker: "Jochemwhite_" });
    expect(chatMessage(fake.questions[1]!.exchanges!.at(-1)!)).toContain('<event about="Jochemwhite_">Jochemwhite_ is attacked by a zombie');
    expect(ofType(t.sent, "wizard.perform")).toHaveLength(1);
    expect(t.events.at(-1)?.stage).toBe("ignored");
    observe(2, "Jochemwhite_ is badly hurt, 2 hearts left");
    await tick();
    expect(t.sent.at(-1)).toEqual({ type: "wizard.act", request_id: requestId, turn: 2, actions: [{ type: "guard" }], temper: "calm", temper_at: "Jochemwhite_" });
  });

  test("when he can't react to something he noticed, he lets it be and stays", async () => {
    let fail = false;
    const t = setup({ brain: fakeBrain(() => (fail ? Promise.reject(new Error("overloaded")) : ANSWER)).brain });
    const requestId = await t.ask();
    fail = true;
    const before = t.sent.length;
    t.fromMod({ type: "wizard.observe", player: STREAMER, data: { request_id: requestId, turn: 1, kind: "night", detail: "Night is falling; monsters will come out" } });
    await tick();
    expect(t.sent.length).toBe(before);
    expect(t.events.at(-1)).toMatchObject({ stage: "ignored", detail: "brain failed: overloaded" });
    // The visit goes on: the next chat line is answered
    fail = false;
    t.chat(requestId, 2, "hello?");
    await tick();
    expect(t.sent.at(-1)).toMatchObject({ type: "wizard.perform", turn: 2, text: ANSWER.speech });
  });
});

describe("wizard sight", () => {
  test("what he sees of the player goes into <world>", () => {
    const text = chatMessage({
      heard: {
        speaker: "Jochemwhite_",
        message: "what do I need?",
        context: { player: { name: "Jochemwhite_", health: "4 / 10 hearts", holding: "enchanted diamond pickaxe", inventory: ["64 cobblestone", "3 diamond"], recently: "broke 12 stone" } },
      },
    });
    expect(text).toContain("<world>Jochemwhite_: health 4 / 10 hearts; holding enchanted diamond pickaxe; inventory: 64 cobblestone, 3 diamond; lately: broke 12 stone</world>");
  });
});

describe("wizard fair play", () => {
  const ok = (command: string) => checkCommand(command).ok;

  test("gives plain food in small amounts, and nothing else", () => {
    expect(checkCommand("give jeb_ minecraft:bread 3")).toEqual({ ok: true, food: 3 });
    expect(checkCommand("give jeb_ cooked_beef")).toEqual({ ok: true, food: 1 });
    for (const command of [
      "give jeb_ diamond_sword",
      "give jeb_ minecraft:golden_apple 1",
      "give jeb_ bread[enchantments={sharpness:5}] 1",
      "give jeb_ bread 9",
      "give @a bread 1",
      "give jeb_ bread 1 extra",
    ]) {
      expect(ok(command)).toBe(false);
    }
  });

  test("lets through words, the sky, mild effects, a few creatures and a sting", () => {
    for (const command of [
      'tellraw @a {"text":"Behold!"}',
      "weather thunder",
      "time set night",
      "particle minecraft:flame ~ ~1 ~",
      "effect give jeb_ minecraft:speed 30 1",
      "effect give jeb_ darkness 10",
      "effect clear jeb_",
      "summon minecraft:bat ~ ~1 ~",
      "summon chicken",
      "damage jeb_ 2",
      "execute at jeb_ run summon zombie ~ ~ ~",
      "execute at jeb_ positioned ~ ~3 ~ run particle flame",
    ]) {
      expect([command, ok(command)]).toEqual([command, true]);
    }
  });

  test("refuses whatever gives an edge, tells where things are, or changes the world", () => {
    for (const command of [
      "gamemode creative jeb_",
      "xp add jeb_ 30 levels",
      "enchant jeb_ sharpness 5",
      "tp jeb_ 0 80 0",
      "locate structure minecraft:stronghold",
      "seed",
      "setblock ~ ~ ~ diamond_block",
      "fill ~ ~ ~ ~5 ~5 ~5 netherite_block",
      "kill @e[type=!player]",
      "kill jeb_",
      "damage jeb_ 20",
      "effect give jeb_ strength 60 1",
      "effect give jeb_ speed 600",
      "effect give jeb_ speed infinite",
      "effect give jeb_ regeneration 15 4",
      "effect give @a speed 60",
      "effect give @e[type=player] night_vision 60",
      "effect give @p speed 60",
      "effect clear @a",
      "effect clear",
      "effect clear jeb_ strength",
      "effect clear jeb_ speed extra",
      "execute at jeb_ run effect give @a speed 60",
      "summon wither",
      "summon minecraft:iron_golem",
      "summon item ~ ~ ~ {Item:{id:diamond,count:64}}",
      "summon zombie ~ ~ ~ {HandItems:[{id:netherite_sword}]}",
      "item replace entity jeb_ armor.head with netherite_helmet",
      "loot give jeb_ loot minecraft:chests/end_city_treasure",
      "data merge entity @s {}",
      "execute as @e run summon bat",
      "execute at jeb_ run give jeb_ diamond 64",
      "execute as run summon bat run give jeb_ diamond",
      "execute at jeb_ store result score x y run summon bat",
    ]) {
      expect([command, ok(command)]).toEqual([command, false]);
    }
  });

  test("keeps the fair actions, says why the others were refused, and counts the food", () => {
    const bread = (count: number): WizardAction => ({ type: "command", command: `give jeb_ bread ${count}` });
    const fair = fairActions(
      [bread(8), { type: "command", command: "give jeb_ diamond 1" }, { type: "mod_action", action: "event.loot_crate", target: "requester" }, LEVITATE, { type: "attack", style: "melee", seconds: 20 }],
      { foodLeft: FOOD_PER_VISIT, mayStrike: false },
    );
    expect(fair.actions).toEqual([bread(8), LEVITATE]);
    expect(fair.food).toBe(8);
    expect(fair.refused.map((r) => [r.type, r.ok])).toEqual([["command", false], ["mod_action", false], ["attack", false]]);
    // The visit's food runs out
    expect(fairActions([bread(8)], { foodLeft: 4, mayStrike: false }).actions).toEqual([]);
    // Furious at last: he strikes, briefly
    expect(fairActions([{ type: "attack", style: "melee", seconds: 20 }], { foodLeft: 0, mayStrike: true }).actions).toEqual([{ type: "attack", style: "melee", seconds: 5 }]);
  });

  test("one battle spell per line; a blast at monsters needs no anger", () => {
    const orb: WizardAction = { type: "attack", style: "arcane_orb" };
    const twice = fairActions([orb, { type: "attack", style: "meteor" }], { foodLeft: 0, mayStrike: true });
    expect(twice.actions).toEqual([{ ...orb, seconds: 5 }]);
    expect(twice.refused.map((r) => r.type)).toEqual(["attack"]);
    const blasts = fairActions(
      [{ type: "blast", style: "meteor", seconds: 60 } as WizardAction, { type: "blast", style: "chain_lightning" }],
      { foodLeft: 0, mayStrike: false },
    );
    expect(blasts.actions).toEqual([{ type: "blast", style: "meteor", seconds: 20 }]);
    expect(blasts.refused.map((r) => r.type)).toEqual(["blast"]);
  });

  test("the model's blast maps to the wire; a rocket is no blast", () => {
    expect(toActions([{ type: "blast", style: "chain_lightning", seconds: 99 }, { type: "attack", style: "meteor", seconds: null }])).toEqual([
      { type: "blast", style: "chain_lightning", seconds: 20 },
      { type: "attack", style: "meteor" },
    ]);
    expect(wizardActionSchema.safeParse({ type: "blast", style: "rocket" }).success).toBe(false);
  });

  test("he won't guard or blast for someone he is angry with", () => {
    const angry = { foodLeft: 0, mayStrike: false, requester: "jeb_", angryAt: new Set(["jeb_"]) };
    const help = fairActions([{ type: "blast", style: "meteor" }, { type: "guard" }, { type: "guard", player: "Dinnerbone" }], angry);
    expect(help.actions).toEqual([{ type: "guard", player: "Dinnerbone" }]);
    expect(help.refused.map((r) => r.type)).toEqual(["blast", "guard"]);
    expect(fairActions([{ type: "guard" }], { ...angry, angryAt: new Set<string>() }).actions).toEqual([{ type: "guard" }]);
  });

  test("showing off is harmless, needs no anger, once per line, battle spells only", () => {
    const show = fairActions([{ type: "showoff", style: "meteor" }, { type: "showoff", style: "arcane_orb" }], { foodLeft: 0, mayStrike: false });
    expect(show.actions).toEqual([{ type: "showoff", style: "meteor" }]);
    expect(show.refused.map((r) => r.type)).toEqual(["showoff"]);
    expect(toActions([{ type: "showoff", style: "chain_lightning" }])).toEqual([{ type: "showoff", style: "chain_lightning" }]);
    expect(wizardActionSchema.safeParse({ type: "showoff", style: "melee" }).success).toBe(false);
  });

  test("his dragon: ride orders pass (several in a line too), never in the Hollow, and dragon attacks are styles", () => {
    const ride = fairActions(
      [{ type: "ride", mode: "end_ride" }, { type: "ride", mode: "give_ride" }],
      { foodLeft: 0, mayStrike: false, requester: "jochemwhite_" },
    );
    expect(ride.actions).toEqual([{ type: "ride", mode: "end_ride" }, { type: "ride", mode: "give_ride" }]);
    expect(ride.refused).toEqual([]);
    expect(fairActions([{ type: "ride", mode: "give_ride" }], { foodLeft: 0, mayStrike: false }).actions).toEqual([]);
    expect(fairActions([{ type: "ride", mode: "mount" }], { foodLeft: 0, mayStrike: false, inHollow: true }).actions).toEqual([]);
    expect(toActions([{ type: "ride", mode: "dismount", structure: null, x: null, z: null }])).toEqual([{ type: "ride", mode: "dismount" }]);
    expect(wizardActionSchema.safeParse({ type: "ride", mode: "fly_away" }).success).toBe(false);
    // A trip in one order: a place on give_ride / fly_to (a structure goes before coordinates), nowhere else
    expect(toActions([{ type: "ride", mode: "give_ride", structure: "trial_chambers", x: null, z: null }])).toEqual([{ type: "ride", mode: "give_ride", structure: "trial_chambers" }]);
    expect(toActions([{ type: "ride", mode: "fly_to", structure: null, x: 120, z: -340 }])).toEqual([{ type: "ride", mode: "fly_to", x: 120, z: -340 }]);
    expect(toActions([{ type: "ride", mode: "fly_to", structure: "village", x: 1, z: 2 }])).toEqual([{ type: "ride", mode: "fly_to", structure: "village" }]);
    expect(toActions([{ type: "ride", mode: "end_ride", structure: "village", x: 1, z: 2 }])).toEqual([{ type: "ride", mode: "end_ride" }]);
    expect(wizardActionSchema.safeParse({ type: "ride", mode: "give_ride", structure: "castle" }).success).toBe(false);
    expect(fairActions([{ type: "ride", mode: "give_ride", structure: "trial_chambers" }], { foodLeft: 0, mayStrike: false, requester: "Notch" }).actions).toEqual([{ type: "ride", mode: "give_ride", structure: "trial_chambers" }]);
    expect(wizardActionSchema.safeParse({ type: "attack", style: "dragon_fire" }).success).toBe(true);
    expect(wizardActionSchema.safeParse({ type: "showoff", style: "dragon_fire" }).success).toBe(false);
  });

  test("stream events keep only the settings he may use, turned down to fair limits", () => {
    const mod = (action: string, metadata?: Record<string, any>) => ({ type: "mod_action" as const, action: action as any, target: "requester", ...(metadata ? { metadata } : {}) });
    const run = (...actions: WizardAction[]) => fairActions(actions, { foodLeft: 0, mayStrike: false });
    expect(run(mod("event.random_mob_spawn", { mob_list: ["minecraft:zombie", "spider"], amount: 50, viewer_list: ["rude name"] })).actions).toEqual([
      mod("event.random_mob_spawn", { mob_list: ["zombie", "spider"], amount: 3 }),
    ]);
    expect(run(mod("event.random_mob_spawn")).actions).toEqual([mod("event.random_mob_spawn", { mob_list: ["zombie"], amount: 1 })]);
    const wither = run(mod("event.random_mob_spawn", { mob_list: ["zombie", "wither"], amount: 1 }));
    expect(wither.actions).toEqual([]);
    expect(wither.refused[0]!.message).toContain("never wither");
    expect(run(mod("disaster.supernova", { level: 10, homing: true, speed: 4 })).actions).toEqual([mod("disaster.supernova", { level: 3 })]);
    expect(run(mod("disaster.windstorm", { level: 9, duration: 600, radius: 50, targets: "all" })).actions).toEqual([
      mod("disaster.windstorm", { level: 3, duration: 15, radius: 5 }),
    ]);
    expect(run(mod("event.celebration", { title: "Hooray", intensity: "extreme", broadcast: true, volume: 2 })).actions).toEqual([
      mod("event.celebration", { intensity: "high", title: "Hooray" }),
    ]);
    expect(run(mod("jumpscare.enderman", { anything: "goes" })).actions).toEqual([mod("jumpscare.enderman")]);
  });

  test("the prompt lists the same limits", () => {
    expect(SYSTEM_PROMPT).toContain("give <player> <food> <count>: bread, apple");
    expect(SYSTEM_PROMPT).toContain("At most 8 pieces at a time and 16 in a visit");
    expect(SYSTEM_PROMPT).not.toContain("loot_crate");
    expect(SYSTEM_PROMPT).toContain('disaster.supernova {"level":1-3}');
    expect(SYSTEM_PROMPT).toContain('"amount":1-3}, only bat, chicken');
  });
});

describe("wizard temper (director)", () => {
  const strike: WizardAction = { type: "attack", style: "melee" };
  const line = (temper: WizardAnswer["temper"], actions: WizardAction[] = []): WizardAnswer => ({ speech: "Hmph!", mood: "grumpy", temper, actions });

  test("strikes only when furious at someone he was already angry at", async () => {
    const replies = [ANSWER, line("furious", [strike]), line("angry", [strike]), line("furious", [strike])];
    const fake = fakeBrain(() => replies.shift()!);
    const t = setup({ brain: fake.brain });
    const requestId = await t.ask();
    // Furious out of nowhere: held back, and he hears why
    t.chat(requestId, 1, "your beard is fake");
    await tick();
    expect(ofType(t.sent, "wizard.perform").at(-1)).toMatchObject({ turn: 1, actions: [] });
    expect(t.events.at(-1)).toMatchObject({ stage: "results", results: [{ type: "attack", ok: false }] });
    // Angry is the warning: still no strike
    t.chat(requestId, 2, "and your hat is silly");
    await tick();
    expect(ofType(t.sent, "wizard.perform").at(-1)).toMatchObject({ turn: 2, actions: [] });
    expect(fake.questions.at(-1)!.exchanges!.at(-1)!.results).toEqual([expect.objectContaining({ type: "attack", ok: false })]);
    // Furious after that: now he does, for five seconds at most
    t.chat(requestId, 3, "old fool");
    await tick();
    expect(ofType(t.sent, "wizard.perform").at(-1)).toMatchObject({ turn: 3, actions: [{ type: "attack", style: "melee", seconds: 5 }] });
  });

  test("anger at one player does not let him strike another, and a viewer's question is not the streamer's doing", async () => {
    const replies = [line("angry"), line("furious", [strike]), line("angry"), line("furious", [strike])];
    const t = setup({ brain: fakeBrain(() => replies.shift()!).brain });
    const requestId = await t.ask();
    // He was angry at the viewer; the streamer's first line can't get them struck
    t.chat(requestId, 1, "hi", "Jochemwhite_");
    await tick();
    expect(ofType(t.sent, "wizard.perform").at(-1)).toMatchObject({ turn: 1, actions: [] });
    t.chat(requestId, 2, "boo", "jeb_");
    await tick();
    t.chat(requestId, 3, "what did I do?", "Dinnerbone");
    await tick();
    expect(ofType(t.sent, "wizard.perform").at(-1)).toMatchObject({ turn: 3, actions: [] });
  });

  test("being hit counts as said to his face: his temper rises, and once furious he may strike back on a hit", async () => {
    const replies = [ANSWER, line("irritated", [strike]), line("angry", [strike]), line("furious", [strike]), line("furious", [strike])];
    const fake = fakeBrain(() => replies.shift()!);
    const t = setup({ brain: fake.brain });
    const requestId = await t.ask();
    const hit = (turn: number) =>
      t.fromMod({ type: "wizard.observe", player: STREAMER, data: { request_id: requestId, turn, kind: "struck", detail: "Jochemwhite_ hit you" } });
    hit(1);
    await tick();
    expect(fake.questions.at(-1)!.exchanges!.at(-1)!.heard).toMatchObject({ kind: "event", event: "struck", speaker: "Jochemwhite_" });
    // Irritated, then angry (the warning): no strike yet, and the mod is told so it can show it
    expect(ofType(t.sent, "wizard.perform").at(-1)).toMatchObject({ turn: 1, actions: [], temper: "irritated", temper_at: "Jochemwhite_" });
    hit(2);
    await tick();
    expect(ofType(t.sent, "wizard.perform").at(-1)).toMatchObject({ turn: 2, actions: [], temper: "angry" });
    // Hit again while he is angry: furious now, and he strikes back on the hit itself
    hit(3);
    await tick();
    expect(ofType(t.sent, "wizard.perform").at(-1)).toMatchObject({ turn: 3, actions: [{ type: "attack", style: "melee" }], temper: "furious" });
    // And on a chat line too
    t.chat(requestId, 4, "and again!", "Jochemwhite_");
    await tick();
    expect(ofType(t.sent, "wizard.perform").at(-1)).toMatchObject({ turn: 4, actions: [{ type: "attack", style: "melee" }] });
  });

  test("the end of a boss fight lets him cool down, but never strike", async () => {
    const replies = [ANSWER, line("irritated"), line("angry"), line("furious", [strike]), line("calm", [strike])];
    const t = setup({ brain: fakeBrain(() => replies.shift()!).brain });
    const requestId = await t.ask();
    for (const turn of [1, 2, 3]) {
      t.chat(requestId, turn, "you fool", "Jochemwhite_");
      await tick();
    }
    expect(ofType(t.sent, "wizard.perform").at(-1)).toMatchObject({ turn: 3, actions: [{ type: "attack" }], temper: "furious" });
    t.fromMod({ type: "wizard.observe", player: STREAMER, data: { request_id: requestId, turn: 4, kind: "fight_over", detail: "Jochemwhite_ wore down your fury" } });
    await tick();
    expect(ofType(t.sent, "wizard.perform").at(-1)).toMatchObject({ turn: 4, actions: [], temper: "calm" });
  });

  test("spared by a player: calm with them at once, counted in his book; slain: the killer is counted", async () => {
    const notes = fakeNotes();
    const replies = [ANSWER, line("irritated"), line("angry"), line("furious", [strike]), line("angry", [strike])];
    const t = setup({ brain: fakeBrain(() => replies.shift()!).brain, notes: notes.store });
    const requestId = await t.ask();
    for (const turn of [1, 2, 3]) {
      t.chat(requestId, turn, "you fool", "Jochemwhite_");
      await tick();
    }
    t.fromMod({ type: "wizard.observe", player: STREAMER, data: { request_id: requestId, turn: 4, kind: "spared", detail: "Jochemwhite_ spared your life" } });
    await tick();
    // He asked to stay angry and strike; spared, he is calm and may not
    expect(ofType(t.sent, "wizard.perform").at(-1)).toMatchObject({ turn: 4, actions: [], temper: "calm" });
    t.fromMod({ type: "wizard.done", player: STREAMER, data: { request_id: requestId, completed: true, reason: "slain", killer: { uuid: STREAMER.uuid, name: "Jochemwhite_" } } });
    await tick();
    await tick();
    expect(notes.rows.get(`smp:${STREAMER.uuid}`)).toMatchObject({ spared: 1, slew: 1 });
  });

  test("other noticed events leave his temper alone", async () => {
    const replies = [ANSWER, line("angry"), line("furious", [strike])];
    const t = setup({ brain: fakeBrain(() => replies.shift()!).brain });
    const requestId = await t.ask();
    t.fromMod({ type: "wizard.observe", player: STREAMER, data: { request_id: requestId, turn: 1, kind: "attacked", detail: "Jochemwhite_ is attacked by a zombie" } });
    await tick();
    t.chat(requestId, 2, "hi", "Jochemwhite_");
    await tick();
    expect(ofType(t.sent, "wizard.perform").at(-1)).toMatchObject({ turn: 2, actions: [] });
  });

  test("what fair play refuses never reaches the mod", async () => {
    const greedy: WizardAnswer = { speech: "Riches!", mood: "proud", temper: "calm", actions: [{ type: "command", command: "give Jochemwhite_ netherite_ingot 64" }, { type: "command", command: "give Jochemwhite_ bread 2" }] };
    const t = setup({ brain: fakeBrain(() => greedy).brain });
    await t.ask();
    expect(t.sent.at(-1)).toMatchObject({ type: "wizard.perform", actions: [{ type: "command", command: "give Jochemwhite_ bread 2" }] });
  });
});

/** A note with an empty tally. */
const note = (n: Partial<WizardNote> & Pick<WizardNote, "meetings" | "lastSeenAt">): WizardNote => ({ entries: [], callName: null, hits: 0, attacks: 0, food: 0, slew: 0, spared: 0, ...n });
const entry = (text: string, at = 0) => ({ text, at });

describe("wizard temper steps", () => {
  test("climbs one step a line at most, cools down as fast as he likes", async () => {
    const { stepped } = await import("./director");
    expect(stepped(undefined, "furious")).toBe("irritated");
    expect(stepped("irritated", "furious")).toBe("angry");
    expect(stepped("angry", "furious")).toBe("furious");
    expect(stepped("furious", "calm")).toBe("calm");
    expect(stepped(undefined, "calm")).toBe("calm");
  });
});

describe("wizard memory", () => {
  const JEB = "853c80ef-3c37-49fd-aa49-938b674adae6";
  const done = (t: ReturnType<typeof setup>, requestId: string) => t.fromMod({ type: "wizard.done", player: STREAMER, data: { request_id: requestId, completed: true } });

  test("says how long ago, and what he noted", () => {
    const day = 24 * 60 * 60 * 1000;
    expect(ago(0, day / 2)).toBe("earlier today");
    expect(ago(0, day)).toBe("yesterday");
    expect(ago(0, 5 * day)).toBe("5 days ago");
    expect(ago(0, 21 * day)).toBe("3 weeks ago");
    expect(memoryText(null, 0)).toBe("You have never met them before.");
    expect(memoryText(note({ entries: [entry("Begged for diamonds.")], meetings: 2, lastSeenAt: 0 }), 3 * day)).toBe(
      "You met them 2 times before, last 3 days ago. Your journal, oldest first: [3 days ago] Begged for diamonds.",
    );
    expect(memoryText(note({ entries: [entry("Rude.")], meetings: 1, lastSeenAt: 0, callName: "Jochem", hits: 14, attacks: 1, food: 4 }), day)).toBe(
      "You met them once before, last yesterday. They asked you to call them Jochem: do. Exact tally over all visits: they hit you 14 times; you attacked them once; you gave them 4 food. Your journal, oldest first: [yesterday] Rude.",
    );
  });

  test("the journal shows the newest entries that fit, and says when older ones are left out", () => {
    const day = 24 * 60 * 60 * 1000;
    const entries = [entry("a".repeat(50), 0), entry("b".repeat(50), day), entry("c".repeat(50), 2 * day)];
    expect(journalText(entries, 3 * day)).toBe(`[3 days ago] ${"a".repeat(50)} [2 days ago] ${"b".repeat(50)} [yesterday] ${"c".repeat(50)}`);
    expect(journalText(entries, 3 * day, 140)).toBe(`(older entries not shown) [2 days ago] ${"b".repeat(50)} [yesterday] ${"c".repeat(50)}`);
    // The newest always shows, however long
    expect(journalText(entries, 3 * day, 10)).toBe(`(older entries not shown) [yesterday] ${"c".repeat(50)}`);
  });

  test("what he remembers goes in as data, once per player", () => {
    expect(userMessage({ question: "hi", viewer: "Viewer", memory: { name: "Jochemwhite_", text: 'Called my <beard> "fake".' } })).toStartWith(
      '<memory about="Jochemwhite_">Called my beard fake.</memory>\nTwitch viewer Viewer asks',
    );
    expect(chatMessage({ heard: { speaker: "jeb_", message: "hello", memory: { name: "jeb_", text: "You have never met them before." } } })).toBe(
      '<memory about="jeb_">You have never met them before.</memory>\n<chat speaker="jeb_">hello</chat>',
    );
    expect(rememberMessage([], [{ name: "jeb_", journal: "" }])).toContain('<journal about="jeb_">(nothing yet)</journal>');
  });

  test("recalls the streamer when he arrives and a speaker on their first line, and rewrites his notes when the visit ends", async () => {
    const notes = fakeNotes({ [`smp:${STREAMER.uuid}`]: note({ entries: [entry("Insulted my beard. Owes me an apology.", 1_000_000 - 2 * 24 * 60 * 60 * 1000)], meetings: 2, lastSeenAt: 1_000_000 - 2 * 24 * 60 * 60 * 1000 }) });
    const fake = fakeBrain(undefined, undefined, () => [{ name: "jochemwhite_", entry: "Apologised at last. Gave him 2 bread." }]);
    const t = setup({ brain: fake.brain, notes: notes.store });
    const requestId = await t.ask();
    await tick();
    expect(fake.questions[0]!.memory).toEqual({ name: "Jochemwhite_", text: "You met them 2 times before, last 2 days ago. Your journal, oldest first: [2 days ago] Insulted my beard. Owes me an apology." });
    t.chat(requestId, 1, "hello", "jeb_", JEB);
    await tick();
    await tick();
    expect(fake.questions[1]!.exchanges!.at(-1)!.heard.memory).toEqual({ name: "jeb_", text: "You have never met them before." });
    // Their second line carries no memory again, and neither does the streamer's
    t.chat(requestId, 2, "still here", "jeb_", JEB);
    await tick();
    await tick();
    t.chat(requestId, 3, "sorry about the beard", "Jochemwhite_");
    await tick();
    await tick();
    expect(fake.questions[3]!.exchanges!.map((e) => e.heard.memory?.name)).toEqual(["jeb_", undefined, undefined]);

    done(t, requestId);
    await tick();
    await tick();
    expect(fake.remembered).toEqual([[{ name: "Jochemwhite_", journal: "[2 days ago] Insulted my beard. Owes me an apology." }, { name: "jeb_", journal: "" }]]);
    // A new entry next to the old one, which stays as it was
    expect(notes.rows.get(`smp:${STREAMER.uuid}`)).toEqual(
      note({ entries: [entry("Insulted my beard. Owes me an apology.", 1_000_000 - 2 * 24 * 60 * 60 * 1000), entry("Apologised at last. Gave him 2 bread.", 1_000_000)], meetings: 3, lastSeenAt: 1_000_000 }),
    );
    // Nothing new on jeb_: no entry, but they have met
    expect(notes.rows.get(`smp:${JEB}`)).toEqual(note({ meetings: 1, lastSeenAt: 1_000_000 }));
    expect(t.events.at(-1)).toMatchObject({ stage: "remembered", detail: "Jochemwhite_, jeb_" });
  });

  test("notes that could not be read are left alone", async () => {
    const written: string[] = [];
    const store: WizardNotesStore = { read: async () => Promise.reject(new Error("db down")), write: async (_s, player) => void written.push(player.name) };
    const fake = fakeBrain();
    const t = setup({ brain: fake.brain, notes: store });
    const requestId = await t.ask();
    await tick();
    expect(fake.questions[0]!.memory).toBeUndefined();
    expect(ofType(t.sent, "wizard.perform")).toHaveLength(1);
    done(t, requestId);
    await tick();
    expect(fake.remembered).toEqual([]);
    expect(written).toEqual([]);
  });

  test("keeps the exact tally and a name asked for in code, not in the notes", async () => {
    const notes = fakeNotes({ [`smp:${STREAMER.uuid}`]: note({ entries: [entry("Rude.")], meetings: 1, lastSeenAt: 0, hits: 5, food: 2 }) });
    const fake = fakeBrain((q) => (q.exchanges?.at(-1)?.heard.message === "call me Jochem" ? { ...ANSWER, callName: "Jochem" } : ANSWER));
    const t = setup({ brain: fake.brain, notes: notes.store });
    const requestId = await t.ask();
    await tick();
    t.chat(requestId, 1, "call me Jochem", "Jochemwhite_");
    await tick();
    await tick();
    // His next line knows the name, even if the line that asked drops out of the conversation
    const hits = [{ name: "Jochemwhite_", uuid: STREAMER.uuid, count: 3 }];
    t.fromMod({ type: "wizard.observe", player: { uuid: STREAMER.uuid, name: "Jochemwhite_" }, data: { request_id: requestId, turn: 2, kind: "struck", detail: "Jochemwhite_ hit you (3rd time this visit)", hits } });
    await tick();
    await tick();
    const context = fake.questions[2]!.exchanges!.at(-1)!.heard.context!;
    expect(context.callNames).toEqual([{ name: "Jochemwhite_", callName: "Jochem" }]);
    expect(context.hits).toEqual([{ name: "Jochemwhite_", count: 3 }]);
    expect(chatMessage(fake.questions[2]!.exchanges!.at(-1)!)).toContain("hit you this visit (exact): Jochemwhite_ 3 times; call them by the name they asked for: Jochemwhite_ is Jochem");
    // The mod's final count (two more hits after the last turn) wins
    t.fromMod({ type: "wizard.done", player: STREAMER, data: { request_id: requestId, completed: true, hits: [{ ...hits[0], count: 5 }] } });
    await tick();
    await tick();
    expect(notes.rows.get(`smp:${STREAMER.uuid}`)).toMatchObject({ meetings: 2, callName: "Jochem", hits: 10, food: 2 });
  });

  test("someone who only hit him gets their hits counted", async () => {
    const notes = fakeNotes();
    const t = setup({ notes: notes.store });
    const requestId = await t.ask();
    await tick();
    t.fromMod({ type: "wizard.done", player: STREAMER, data: { request_id: requestId, completed: true, hits: [{ name: "jeb_", uuid: JEB, count: 2 }] } });
    await tick();
    await tick();
    expect(notes.rows.get(`smp:${JEB}`)).toMatchObject({ hits: 2, meetings: 1 });
  });

  test("a memory on a line trimmed from a long visit moves to the first message", async () => {
    const fake = fakeBrain();
    const t = setup({ brain: fake.brain, notes: fakeNotes().store, hourlyLimit: 100 });
    const requestId = await t.ask();
    await tick();
    t.chat(requestId, 1, "hello", "jeb_", JEB);
    await tick();
    await tick();
    for (let turn = 2; turn <= 32; turn++) {
      t.chat(requestId, turn, `line ${turn}`, "Jochemwhite_");
      await tick();
      await tick();
    }
    const last = fake.questions.at(-1)!;
    expect(last.exchanges!.some((e) => e.heard.memory?.name === "jeb_")).toBe(false);
    expect(last.memories).toEqual([{ name: "jeb_", text: "You have never met them before." }]);
    expect(userMessage(last)).toContain('<memory about="jeb_">');
  });
});

describe("wizard hearing several people (director)", () => {
  const COEN = "5b1d5a4e-7c35-4b6e-9a51-2a3f3c0f4b11";
  const batch = (t: ReturnType<typeof setup>, request_id: string, turn: number, lines: Array<{ name: string; uuid: string; message: string; voice?: boolean; looking?: boolean }>) =>
    t.fromMod({
      type: "wizard.chat",
      player: { uuid: lines[0]!.uuid, name: lines[0]!.name },
      data: { request_id, turn, message: lines[0]!.message, ...(lines[0]!.voice ? { voice: true } : {}), ...(lines[0]!.looking !== undefined ? { looking: lines[0]!.looking } : {}), lines, hostiles: 0 },
    });

  test("everything said since his last line goes in as one exchange; spoken lines are marked aloud, with the gaze", async () => {
    const fake = fakeBrain();
    const t = setup({ brain: fake.brain });
    const requestId = await t.ask();
    batch(t, requestId, 1, [
      { name: "Jochemwhite_", uuid: STREAMER.uuid, message: "where are diamonds?", voice: true, looking: true },
      { name: "Coen", uuid: COEN, message: "ask him for food", voice: true, looking: false },
    ]);
    await tick();
    const heard = fake.questions[1]!.exchanges!.at(-1)!.heard;
    expect(heard).toMatchObject({ speaker: "Jochemwhite_", message: "where are diamonds?", aloud: true, looking: true, others: [{ speaker: "Coen", message: "ask him for food", aloud: true, looking: false }] });
    const text = chatMessage(fake.questions[1]!.exchanges!.at(-1)!);
    expect(text).toContain('<chat speaker="Jochemwhite_" aloud="yes" looking="yes">where are diamonds?</chat>\n<chat speaker="Coen" aloud="yes" looking="no">ask him for food</chat>');
    expect(t.events.find((e) => e.stage === "heard")).toMatchObject({ message: "Jochemwhite_: where are diamonds? / Coen: ask him for food", detail: "aloud" });
  });

  test("a typed line alone renders as before", () => {
    expect(chatMessage({ heard: { speaker: "jeb_", message: "hi" } })).toBe('<chat speaker="jeb_">hi</chat>');
  });

  test("with several speakers he turns to the one he names; his temper and actions are toward them", async () => {
    const replies: WizardAnswer[] = [ANSWER, { speech: "Coen, no food for you.", mood: "grumpy", temper: "irritated", actions: [], to: "coen" }];
    const t = setup({ brain: fakeBrain(() => replies.shift()!).brain });
    const requestId = await t.ask();
    batch(t, requestId, 1, [
      { name: "Jochemwhite_", uuid: STREAMER.uuid, message: "hi wizard" },
      { name: "Coen", uuid: COEN, message: "give me food" },
    ]);
    await tick();
    expect(ofType(t.sent, "wizard.perform").at(-1)).toMatchObject({ turn: 1, to: "Coen", temper: "irritated", temper_at: "Coen" });
  });

  test("someone who did not speak can't be named as the one he answers", async () => {
    const replies: WizardAnswer[] = [ANSWER, { speech: "Hmph.", mood: "grumpy", temper: "irritated", actions: [], to: "Dinnerbone" }];
    const t = setup({ brain: fakeBrain(() => replies.shift()!).brain });
    const requestId = await t.ask();
    batch(t, requestId, 1, [
      { name: "Jochemwhite_", uuid: STREAMER.uuid, message: "hi" },
      { name: "Coen", uuid: COEN, message: "yo" },
    ]);
    await tick();
    expect(ofType(t.sent, "wizard.perform").at(-1)).toMatchObject({ to: "Jochemwhite_", temper_at: "Jochemwhite_" });
  });

  test("one speaker: no `to` on the line", async () => {
    const t = setup();
    const requestId = await t.ask();
    t.chat(requestId, 1, "hello");
    await tick();
    expect(ofType(t.sent, "wizard.perform").at(-1)!.to).toBeUndefined();
  });

  test("talk that was not for him: he keeps quiet and the mod hears he overheard it", async () => {
    const replies: WizardAnswer[] = [ANSWER, { speech: "", mood: "mysterious", temper: "calm", actions: [{ type: "guard" }] }];
    const t = setup({ brain: fakeBrain(() => replies.shift()!).brain });
    const requestId = await t.ask();
    batch(t, requestId, 1, [
      { name: "Jochemwhite_", uuid: STREAMER.uuid, message: "chat, look at this house", voice: true, looking: false },
      { name: "Coen", uuid: COEN, message: "nice roof man", voice: true, looking: false },
    ]);
    await tick();
    // Overheard: no actions, even if the model tried some
    expect(t.sent.at(-1)).toMatchObject({ type: "wizard.act", request_id: requestId, turn: 1, actions: [], overheard: true });
    expect(t.events.at(-1)?.stage).toBe("overheard");
  });

  test("the prompt explains aloud lines, several speakers and overhearing", () => {
    expect(SYSTEM_PROMPT).toContain('aloud="yes"');
    expect(SYSTEM_PROMPT).toContain("you only overheard it");
    expect(SYSTEM_PROMPT).toContain("to: the player name of the one you answer");
  });
});


describe("wizard speech stream", () => {
  const feed = (json: string, size: number) => {
    let speech = "";
    const fields: Array<[string, string | null]> = [];
    const stream = new SpeechStream({ speech: (t) => (speech += t), field: (k, v) => fields.push([k, v]) });
    for (let i = 0; i < json.length; i += size) stream.push(json.slice(i, i + size));
    return { speech, fields };
  };
  const ANSWER_JSON = JSON.stringify({ to: null, mood: "grumpy", sound: "thunder", speech: 'He said "no" \\ caf\u00e9 — line\nend', temper: "calm", actions: [{ type: "command", command: "say speech" }], call_name: null });

  test("decodes the speech as it streams, whatever the split, escapes included", () => {
    for (const size of [1, 2, 3, 7, 1000]) {
      const { speech, fields } = feed(ANSWER_JSON, size);
      expect(speech).toBe(JSON.parse(ANSWER_JSON).speech);
      expect(fields.slice(0, 3)).toEqual([["to", null], ["mood", "grumpy"], ["sound", "thunder"]]);
    }
  });

  test("a speech key inside an action is not his speech", () => {
    const { speech } = feed('{"to":null,"actions":[{"speech":"nope"}],"speech":"yes"}', 4);
    expect(speech).toBe("yes");
  });
});

/** A live voice the test drives: what was pushed, and frames it lets out. */
function fakeLive() {
  const sessions: Array<{ pushed: string[]; ended: boolean; aborted: boolean; release: () => void }> = [];
  const liveTts: LiveTts = {
    open(): LiveTtsSession {
      let release!: () => void;
      const gate = new Promise<void>((r) => (release = r));
      const rec = { pushed: [] as string[], ended: false, aborted: false, release };
      sessions.push(rec);
      return {
        push: (t) => void rec.pushed.push(t),
        end: () => void (rec.ended = true),
        abort: () => void ((rec.aborted = true), release()),
        frames: (async function* () {
          yield new Int16Array(960);
          await gate;
          if (!rec.aborted) yield new Int16Array(960);
        })(),
        spokenBy: (ms) => rec.pushed.join("").slice(0, Math.floor(ms / 100)),
        aligned: () => true,
      };
    },
  };
  return { liveTts, sessions };
}

/** A brain that streams its speech in pieces, then answers. */
function streamingBrain(pieces: string[], answer: WizardAnswer, hold?: Promise<void>) {
  const questions: WizardQuestion[] = [];
  const brain: WizardBrain = {
    answer: async (q, _lookup, live) => {
      questions.push(structuredClone(q));
      live?.field?.("mood", answer.mood);
      for (const p of pieces) live?.speech(p);
      if (hold) await hold;
      if (live?.signal?.aborted) throw new Error("aborted");
      return answer;
    },
    repair: async () => [],
    remember: async () => [],
  };
  return { brain, questions };
}

describe("wizard live voice (director)", () => {
  test("he starts talking on the first written words: wizard.speak first, the voice streams, perform follows", async () => {
    const live = fakeLive();
    const line: WizardAnswer = { speech: "  Ha! Fly, Viewer!", mood: "amused", temper: "calm", actions: [LEVITATE] };
    const fake = streamingBrain(["  Ha! ", "Fly, ", "Viewer!"], line);
    const t = setup({ brain: fake.brain, liveTts: live.liveTts });
    const requestId = await t.ask();
    await tick();
    const types = t.sent.map((m) => m.type).filter((x) => x.startsWith("wizard.") || x.startsWith("audio."));
    expect(types[0]).toBe("wizard.speak");
    expect(types.indexOf("wizard.perform")).toBeGreaterThan(0);
    expect(types).toContain("audio.chunk");
    expect(t.sent.find((m) => m.type === "wizard.speak")).toMatchObject({ request_id: requestId, turn: 0, mood: "amused" });
    expect(live.sessions[0]!.pushed.join("")).toBe("Ha! Fly, Viewer!");
    expect(live.sessions[0]!.ended).toBe(true);
    expect(ofType(t.sent, "wizard.perform").at(-1)).toMatchObject({ text: "Ha! Fly, Viewer!", streamed: true, audio: true, actions: [LEVITATE] });
    live.sessions[0]!.release();
    await tick();
    await tick();
    expect(ofType(t.sent, "audio.end").at(-1)).toMatchObject({ stream_id: requestId });
  });

  test("a silent reply opens the voice for nothing and closes it unused", async () => {
    const live = fakeLive();
    const replies: WizardAnswer[] = [ANSWER, { speech: "", mood: "mysterious", temper: "calm", actions: [] }];
    let i = 0;
    const brain: WizardBrain = { answer: async () => replies[i++]!, repair: async () => [], remember: async () => [] };
    const t = setup({ brain, liveTts: live.liveTts });
    const requestId = await t.ask();
    t.chat(requestId, 1, "chat, look at this", "jeb_");
    await tick();
    expect(live.sessions[1]!.aborted).toBe(true);
    expect(live.sessions[1]!.pushed).toEqual([]);
    expect(ofType(t.sent, "wizard.speak")).toHaveLength(0);
  });

  test("talked over: his voice stops, the mod is told, and the conversation keeps what he got out, cut", async () => {
    const live = fakeLive();
    const fake = streamingBrain(["Listen well, for I shall now explain everything about diamonds"], { speech: "x", mood: "proud", temper: "calm", actions: [LEVITATE] });
    const t = setup({ brain: fake.brain, liveTts: live.liveTts });
    const requestId = await t.ask();
    await tick();
    expect(t.director.speakingLine("smp", requestId)).toContain("Listen well");
    expect(t.director.interrupt("smp", requestId, "jeb_")).toBe(true);
    expect(live.sessions[0]!.aborted).toBe(true);
    expect(t.sent.find((m) => m.type === "wizard.interrupt")).toEqual({ type: "wizard.interrupt", request_id: requestId, turn: 0, by: "jeb_" });
    // The mod says 1.2 s played: with this fake alignment that is 12 characters
    t.fromMod({ type: "wizard.interrupted", player: STREAMER, data: { request_id: requestId, turn: 0, played_ms: 1200 } });
    await tick();
    expect(t.events.filter((e) => e.stage === "interrupted").at(-1)).toMatchObject({ speech: "Listen well,—", speaker: "jeb_" });
    t.chat(requestId, 1, "wait, I already know", "jeb_");
    await tick();
    const said = fake.questions.at(-1)!.exchanges!.at(-1)!.said;
    expect(said).toMatchObject({ speech: "Listen well,—", interrupted: true, interruptedBy: "jeb_", actions: [] });
    // The newest message says so plainly, so he tells them off first
    expect(chatMessage(fake.questions.at(-1)!.exchanges!.at(-1)!)).toContain('<interrupted by="jeb_">You were saying "Listen well,—" when jeb_ cut you off.');
  });

  test("more said before he answered replaces the unanswered line, so the brain sees it once", async () => {
    let release!: () => void;
    const hold = new Promise<void>((r) => (release = r));
    const replies: WizardAnswer[] = [ANSWER];
    let calls = 0;
    const questions: WizardQuestion[] = [];
    const brain: WizardBrain = {
      answer: async (q) => {
        questions.push(structuredClone(q));
        calls++;
        if (calls === 2) await hold;
        return replies[0]!;
      },
      repair: async () => [],
      remember: async () => [],
    };
    const t = setup({ brain });
    const requestId = await t.ask();
    t.chat(requestId, 1, "where are", "jeb_");
    t.chat(requestId, 2, "where are diamonds?", "jeb_");
    await tick();
    expect(questions.at(-1)!.exchanges!.map((e) => e.heard.message)).toEqual(["where are diamonds?"]);
    release();
  });
});

describe("wizard live voice (ElevenLabs WebSocket)", () => {
  function fakeSocket() {
    const sent: any[] = [];
    let url = "";
    const socket: TtsSocket & { open(): void; says(m: unknown): void } = {
      readyState: 0,
      send: (d: string) => void sent.push(JSON.parse(d)),
      close: () => void socket.onclose?.({ code: 1000 }),
      onopen: null,
      onmessage: null,
      onerror: null,
      onclose: null,
      open: () => {
        (socket as { readyState: number }).readyState = 1;
        socket.onopen?.({});
      },
      says: (m) => socket.onmessage?.({ data: JSON.stringify(m) }),
    };
    const tts = createElevenLabsLiveTts({ apiKey: "k", voiceId: "v", model: "eleven_flash_v2_5", connect: (u) => ((url = u), socket) });
    return { tts, socket, sent, url: () => url };
  }
  const pcm = (ms: number) => Buffer.from(new Uint8Array(ms * 48)).toString("base64");

  test("queues until open; streams audio as 48 kHz frames; knows what was said by when", async () => {
    const f = fakeSocket();
    const session = f.tts.open();
    expect(f.url()).toContain("model_id=eleven_flash_v2_5");
    expect(f.url()).toContain("auto_mode=true");
    session.push("Hello there. Gen");
    expect(f.sent).toEqual([]);
    f.socket.open();
    expect(f.sent.map((m) => m.text)).toEqual([" ", "Hello there. "]);
    session.end();
    f.socket.says({ audio: pcm(100), alignment: { chars: ["H", "e"], charStartTimesMs: [0, 50] } });
    f.socket.says({ audio: pcm(100), alignment: { chars: ["l", "o"], charStartTimesMs: [0, 50] } });
    f.socket.says({ isFinal: true, audio: null });
    let samples = 0;
    for await (const piece of session.frames) samples += piece.length;
    expect(samples).toBe(9600);
    expect(session.spokenBy(120)).toBe("Hel");
    expect(f.sent.slice(-2)).toEqual([{ text: "Gen ", flush: true }, { text: "" }]);
  });

  test("abort ends the frames at once", async () => {
    const f = fakeSocket();
    const session = f.tts.open();
    f.socket.open();
    const reading = (async () => {
      let n = 0;
      for await (const _ of session.frames) n++;
      return n;
    })();
    session.abort();
    expect(await reading).toBe(0);
  });

  test("text goes to the voice in whole clauses, never a split word", () => {
    const chunker = new TextChunker();
    const deltas = ["D", "ragged here", " by your", " ch", "at's", " chann", "el points, Jochemw", "hite_, like a h", "ound. F", "ine, behold"];
    const out = deltas.flatMap((d) => chunker.push(d));
    expect(out).toEqual(["Dragged here by your chat's channel points, ", "Jochemwhite_, ", "like a hound. ", "Fine, "]);
    expect(chunker.flush()).toBe("behold ");
    // A long stretch without punctuation goes out at a word boundary
    const long = new TextChunker();
    expect(long.push("and then the very old wizard walked slowly over the hill to")).toEqual(["and then the very old wizard walked slowly over the hill "]);
  });

  test("only flash and multilingual models stream", () => {
    expect(liveTtsSupports("eleven_flash_v2_5")).toBe(true);
    expect(liveTtsSupports("eleven_v4_turbo")).toBe(false);
  });
});

describe("wizard cut off (temper)", () => {
  test("being cut off no longer forces his temper: he follows the brain (an apology may calm him)", async () => {
    const live = fakeLive();
    const calm: WizardAnswer = { speech: "Now listen closely to my long story about diamonds", mood: "proud", temper: "calm", actions: [] };
    const t = setup({ brain: streamingBrain([calm.speech], calm).brain, liveTts: live.liveTts });
    const requestId = await t.ask();
    await tick();
    t.director.interrupt("smp", requestId, "jeb_");
    t.chat(requestId, 1, "sorry, I did not mean to interrupt", "jeb_");
    await tick();
    expect(ofType(t.sent, "wizard.perform").at(-1)).toMatchObject({ temper: "calm", temper_at: "jeb_" });
  });

  test("the note asks him to weigh an apology", () => {
    const text = chatMessage({ said: { speech: "Now—", mood: "proud", temper: "calm", actions: [], interrupted: true, interruptedBy: "jeb_" }, heard: { speaker: "jeb_", message: "sorry!" } });
    expect(text).toContain("if they apologized");
  });
});

describe("wizard style reminder", () => {
  const ex = (speech: string) =>
    ({ said: { speech, mood: "grumpy", temper: "calm", actions: [] }, heard: { speaker: "Jochemwhite_", message: "x", context: { callNames: [{ name: "Jochemwhite_", callName: "Jochem" }] } } }) as WizardExchange;

  test("after his name, no name; after long lines, a short one; after clipped ones, a bit more", () => {
    const named = [ex("Fine."), ex("Hmph, Jochem.")];
    expect(styleNote(named, named[1]!)).toContain("leave it out");
    const long = [ex("x".repeat(90)), ex("y".repeat(95))];
    expect(styleNote(long, long[1]!)).toContain("keep this one short");
    const clipped = [ex("No."), ex("Fine."), ex("Hmph.")];
    expect(styleNote(clipped, clipped[2]!)).toContain("say a bit more");
    const fine = [ex("That's a decent question, really."), ex("Go on then.")];
    expect(styleNote(fine, fine[1]!)).toBe("");
  });

  test("the newest chat line carries it; older ones and events don't", () => {
    const exchanges = [ex("Hmph, Jochem."), ex("Jochem, again.")];
    const messages = conversation({ question: "", viewer: "v", exchanges });
    expect(messages.at(-1)!.content).toContain("<style>");
    expect(messages.at(-3)!.content).not.toContain("<style>");
  });
});

describe("wizard starter kit (fair play)", () => {
  const give = (command: string): WizardAction => ({ type: "command", command });
  test("wooden and stone tools once each, three in a visit; basic materials capped; iron never", () => {
    const fair = fairActions(
      [give("give jeb_ stone_pickaxe 1"), give("give jeb_ stone_pickaxe 1"), give("give jeb_ coal 16"), give("give jeb_ iron_pickaxe 1")],
      { foodLeft: 16, mayStrike: false },
    );
    expect(fair.actions).toEqual([give("give jeb_ stone_pickaxe 1"), give("give jeb_ coal 16")]);
    expect(fair.tools).toEqual(["stone_pickaxe"]);
    expect(fair.basics).toBe(16);
    expect(fair.refused.map((r) => r.message)).toEqual([expect.stringContaining("already this visit"), expect.stringContaining("never iron or better")]);
    const later = fairActions([give("give jeb_ wooden_axe 1"), give("give jeb_ stone_sword 1"), give("give jeb_ torch 20")], { foodLeft: 16, mayStrike: false, toolsGiven: new Set(["stone_pickaxe", "stone_axe"]), basicsLeft: 4 });
    expect(later.actions).toEqual([give("give jeb_ wooden_axe 1")]);
  });

  test("he may set down a furnace or crafting table, twice a visit", () => {
    const place = (block: "furnace" | "crafting_table"): WizardAction => ({ type: "place", block });
    const fair = fairActions([place("furnace"), place("crafting_table")], { foodLeft: 16, mayStrike: false, placesLeft: 1 });
    expect(fair.actions).toEqual([place("furnace")]);
    expect(fair.places).toBe(1);
    expect(fairActions([place("furnace")], { foodLeft: 16, mayStrike: false, inHollow: true }).actions).toEqual([]);
  });
});

describe("wizard work asks a player", () => {
  test("the question goes to the mod; once he noticed it, what that player says next is the answer, and he only acknowledges it", async () => {
    const answers: string[] = [];
    let turns = 0;
    const fake = fakeBrain(() => (turns++ === 0 ? { ...ANSWER, actions: [], work: "build a hut from the stone in my chest" } : { ...ANSWER, actions: [] }));
    fake.brain.work = async (_order, _skill, opts) => {
      answers.push(await opts!.ask!("May I use the 40 cobblestone in your chest?", "jeb_"));
      return { report: "Built it.", ok: true, interrupted: false, rounds: 1, skills: 0 };
    };
    const t = setup({ brain: fake.brain });
    const requestId = await t.ask();
    await tick();
    expect(ofType(t.sent, "wizard.work_ask")).toEqual([{ type: "wizard.work_ask", request_id: requestId, question: "May I use the 40 cobblestone in your chest?", player: "jeb_" }]);
    // Said before he asked it: not the answer
    t.chat(requestId, 1, "look at this chat");
    await tick();
    expect(answers).toEqual([]);
    t.fromMod({ type: "wizard.observe", player: STREAMER, data: { request_id: requestId, turn: 2, kind: "work_ask", detail: "your work asks jeb_: May I use the 40 cobblestone in your chest?" } });
    await tick();
    t.chat(requestId, 3, "ja prima, pak maar");
    await tick();
    await tick();
    expect(answers).toEqual(['jeb_ answered: "ja prima, pak maar"']);
    const last = fake.questions.at(-1)?.exchanges?.at(-1);
    expect(last?.heard.context?.answering).toBe("May I use the 40 cobblestone in your chest?");
    expect(ofType(t.sent, "wizard.work_done")).toHaveLength(1);
  });
});
