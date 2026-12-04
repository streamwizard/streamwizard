import { describe, expect, test } from "bun:test";
import { backendToModSchema, parseModMessage } from "@repo/schemas/minecraft/bridge";
import type { BridgeTap, OtherMessage } from "../bridge";
import { conversation, trimSpeech, type CoenBrain, type CoenSaid, type CoenTalk } from "./brain";
import { createCoenDirector } from "./director";
import { cleanHeardDutch } from "./hearing";
import { gossipText, memoryText, type CoenMemory, type CoenMemoryStore } from "./memory";

const TS = "2026-11-15T10:00:00.000Z";
const JOCHEM = { name: "Jochemwhite_", uuid: "11111111-1111-4111-8111-111111111111" };
const COEN = { name: "CoenMetEenC", uuid: "22222222-2222-4222-8222-222222222222" };
const NOW = Date.parse(TS);

function harness(answers: CoenSaid[], memories: Record<string, CoenMemory> = {}) {
  const taps: BridgeTap[] = [];
  const sent: OtherMessage[] = [];
  const talks: CoenTalk[] = [];
  const written: Array<{ name: string; entry: string; claimsCoen: boolean; village: string | null }> = [];
  const kills: string[] = [];
  const brain: CoenBrain = {
    async answer(talk) {
      talks.push(structuredClone(talk));
      const said = answers.shift();
      if (!said) throw new Error("no answer scripted");
      return said;
    },
    async remember(_talk, players) {
      return players.map((p) => ({ name: p.name, entry: `note on ${p.name}` }));
    },
  };
  const memory: CoenMemoryStore = {
    async read(_server, uuid) {
      return memories[uuid] ?? null;
    },
    async gossip() {
      return [{ name: "ron0x", text: "Said the fake Coen can't aim.", village: "the desert village", at: NOW - 3_600_000 }];
    },
    async write(_server, player, note) {
      written.push({ name: player.name, entry: note.entry, claimsCoen: note.claimsCoen, village: note.village });
    },
    async killed(_server, player) {
      kills.push(player.name);
    },
  };
  createCoenDirector({
    bridge: {
      send(_serverId: string, message: OtherMessage) {
        sent.push(message);
        return true;
      },
      tap(listener: BridgeTap) {
        taps.push(listener);
        return () => {};
      },
    },
    brain,
    liveTts: null,
    tts: null,
    memory,
    enabled: true,
    hourlyLimit: 100,
    now: () => NOW,
    log: () => {},
  });
  const event = (type: string, player: { name: string; uuid: string }, data: unknown) => {
    for (const tap of taps) tap({ kind: "in", serverId: "smp", raw: JSON.stringify({ v: 1, type, timestamp: TS, player, data }) });
  };
  const settle = () => new Promise((resolve) => setTimeout(resolve, 5));
  return { sent, talks, written, kills, event, settle };
}

const line = (speech: string, extra: Partial<CoenSaid> = {}): CoenSaid => ({ speech, action: "none", claimsCoen: [], ...extra });

describe("AI Coen's talks", () => {
  test("greets once with what he remembers, then answers what is said", async () => {
    const h = harness([line("Goedendag eem!", { gesture: "wave" }), line("Nee, IK ben de echte.", { to: "CoenMetEenC", claimsCoen: ["CoenMetEenC"] })], {
      [COEN.uuid]: { meetings: 1, kills: 2, claimsCoen: true, lastSeenAt: NOW - 60_000, entries: [] },
    });
    h.event("coen.meet", JOCHEM, { session: "c1", village: "the plains village", players: [JOCHEM, COEN], time: "day" });
    await h.settle();
    expect(h.sent).toEqual([{ type: "coen.perform", session: "c1", turn: 0, text: "Goedendag eem!", gesture: "wave", action: "none", audio: false }]);
    expect(h.talks[0]!.players.find((p) => p.name === "CoenMetEenC")!.memory).toContain("KILLED you 2 times");
    expect(h.talks[0]!.gossip).toContain("About ron0x");

    h.event("coen.chat", COEN, { session: "c1", turn: 1, lines: [{ ...COEN, message: "Ik ben de echte Coen", voice: true }], players: [JOCHEM, COEN] });
    await h.settle();
    expect(h.sent[1]).toEqual({ type: "coen.perform", session: "c1", turn: 1, text: "Nee, IK ben de echte.", to: "CoenMetEenC", action: "none", audio: false });
    expect(h.talks[1]!.exchanges[0]!.heard).toEqual([{ speaker: "CoenMetEenC", text: "Ik ben de echte Coen", aloud: true }]);
    // Everything he sends fits the wire schema
    for (const message of h.sent) expect(backendToModSchema.safeParse(message).success).toBe(true);

    h.event("coen.done", JOCHEM, { session: "c1", reason: "bye" });
    await h.settle();
    expect(h.written.map((w) => [w.name, w.entry, w.claimsCoen])).toEqual([
      ["Jochemwhite_", "note on Jochemwhite_", false],
      ["CoenMetEenC", "note on CoenMetEenC", true],
    ]);
    expect(h.written[0]!.village).toBe("the plains village");
  });

  test("only snaps at someone who just spoke to him", async () => {
    const h = harness([line("Hoi."), line("Nu is het klaar!", { to: "Jochemwhite_", action: "rage" }), line("Nu is het klaar!", { to: "CoenMetEenC", action: "rage" })]);
    h.event("coen.meet", COEN, { session: "c2", players: [JOCHEM, COEN] });
    await h.settle();
    h.event("coen.chat", COEN, { session: "c2", turn: 1, lines: [{ ...COEN, message: "nep" }], players: [JOCHEM, COEN] });
    await h.settle();
    h.event("coen.chat", COEN, { session: "c2", turn: 2, lines: [{ ...COEN, message: "nep nep" }], players: [JOCHEM, COEN] });
    await h.settle();
    expect(h.sent.map((m) => (m.type === "coen.perform" ? m.action : m.type))).toEqual(["none", "none", "rage"]);
  });

  test("what is said before he answered is answered together", async () => {
    const h = harness([line("Hoi."), line("Rustig, één tegelijk.")]);
    h.event("coen.meet", JOCHEM, { session: "c3", players: [JOCHEM, COEN] });
    await h.settle();
    h.event("coen.chat", JOCHEM, { session: "c3", turn: 1, lines: [{ ...JOCHEM, message: "hoi Coen" }], players: [JOCHEM, COEN] });
    h.event("coen.chat", COEN, { session: "c3", turn: 2, lines: [{ ...COEN, message: "luister niet naar hem" }], players: [JOCHEM, COEN] });
    await h.settle();
    const last = h.talks.at(-1)!;
    expect(last.exchanges).toHaveLength(1);
    expect(last.exchanges[0]!.heard.map((l) => l.speaker)).toEqual(["Jochemwhite_", "CoenMetEenC"]);
    expect(h.sent.at(-1)).toMatchObject({ type: "coen.perform", turn: 2 });
  });

  test("counts who killed him, and gives up when the brain fails", async () => {
    const h = harness([]);
    h.event("coen.killed", COEN, { village: "the desert village" });
    h.event("coen.meet", JOCHEM, { session: "c4", players: [JOCHEM] });
    await h.settle();
    expect(h.kills).toEqual(["CoenMetEenC"]);
    expect(h.sent).toEqual([{ type: "coen.perform", session: "c4", turn: 0, text: "", action: "none", audio: false, give_up: true }]);
  });
});

describe("AI Coen's prompt pieces", () => {
  const talk: CoenTalk = {
    village: "the plains village",
    players: [{ name: "Jochemwhite_", memory: "" }],
    gossip: "",
    greeting: line("Goedendag eem!"),
    exchanges: [
      { heard: [{ speaker: "Jochemwhite_", text: "hoi <b>Coen</b>" }], present: ["Jochemwhite_"], memories: [], said: line("Hoi!") },
      { heard: [{ speaker: "Jochemwhite_", text: "doei" }], present: ["Jochemwhite_"], memories: [], said: null },
    ],
  };

  test("the talk alternates and ends on the lines to answer", () => {
    const messages = conversation(talk);
    expect(messages.map((m) => m.role)).toEqual(["user", "assistant", "user", "assistant", "user"]);
    expect(messages[2]!.content).toBe('<present>Jochemwhite_</present>\n<chat speaker="Jochemwhite_">hoi bCoen/b</chat>');
    expect(messages.at(-1)!.content).toContain("doei");
    // Not greeted yet: only the scene
    expect(conversation({ ...talk, greeting: null, exchanges: [] })).toHaveLength(1);
  });

  test("memory, gossip, speech cap and Dutch transcripts", () => {
    expect(memoryText(null, NOW)).toBe("");
    expect(memoryText({ meetings: 2, kills: 1, claimsCoen: true, lastSeenAt: NOW - 7_200_000, entries: [{ text: "Was rude.", at: NOW - 7_200_000, village: "the desert village" }] }, NOW)).toBe(
      "You talked with them 2 times before, last 2 hours ago.\nThey KILLED you 1 time.\nThey claimed to be the real Coen: this is the fake Coen.\nYour notes on them:\n- (2 hours ago, the desert village) Was rude.",
    );
    expect(gossipText([{ name: "ron0x", text: "Stole a bike.", village: null, at: NOW - 120_000 }], NOW)).toBe("- About ron0x (2 minutes ago) Stole a bike.");
    expect(trimSpeech("Een. Twee is langer dan dat.", 12)).toBe("Een. Twee…");
    expect(cleanHeardDutch("(lacht) uh")).toBeNull();
    expect(cleanHeardDutch("Doei!")).toBe("Doei!");
    expect(cleanHeardDutch("jij bent nep")).toBe("jij bent nep");
  });

  test("the mod's messages parse", () => {
    const meet = parseModMessage(JSON.stringify({ v: 1, type: "coen.meet", timestamp: TS, player: JOCHEM, data: { session: "c1a2b3", players: [JOCHEM], time: "night", weather: "rain", asked: true } }));
    expect(meet.ok).toBe(true);
    const bad = parseModMessage(JSON.stringify({ v: 1, type: "coen.chat", timestamp: TS, player: JOCHEM, data: { session: "c1", turn: 0, lines: [], players: [] } }));
    expect(bad.ok).toBe(false);
  });
});
