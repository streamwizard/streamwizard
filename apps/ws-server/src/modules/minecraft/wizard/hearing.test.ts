import { describe, expect, test } from "bun:test";
import { createMinecraftBridge, type MinecraftSocket } from "../bridge";
import { TS } from "../test-fakes";
import { cleanHeard, createWizardHearing, isBargeIn, isEcho, type WizardHearingEvent } from "./hearing";
import { createScribeRealtime, type SttSession, type SttSocket, type WizardStt } from "./stt";

const tick = () => new Promise((r) => setTimeout(r, 0));
const PLAYER = { uuid: "82e95e4f-1bb4-4d84-93be-c94d73151661", name: "Jochemwhite_" };

/** A socket that records what was sent; the test plays the server. */
function fakeSocket() {
  const sent: any[] = [];
  let url = "";
  let headers: Record<string, string> = {};
  const socket: SttSocket & { serverSays(msg: unknown): void } = {
    readyState: 1,
    send: (data: string) => void sent.push(JSON.parse(data)),
    close: () => void (sent.push("closed"), socket.onclose?.({ code: 1000 })),
    onopen: null,
    onmessage: null,
    onerror: null,
    onclose: null,
    serverSays: (msg) => socket.onmessage?.({ data: JSON.stringify(msg) }),
  };
  const stt = createScribeRealtime({
    apiKey: "key",
    model: "scribe_v2_realtime",
    connect: (u, h) => ((url = u), (headers = h), socket),
  });
  return { stt, socket, sent, url: () => url, headers: () => headers };
}

describe("speech-to-text (Scribe realtime)", () => {
  test("connects with the key, English 16 kHz, manual commit and the keyterms", () => {
    const f = fakeSocket();
    f.stt.open(["Wizard", "Jochemwhite_"]);
    expect(f.headers()).toEqual({ "xi-api-key": "key" });
    const url = new URL(f.url());
    expect(url.origin + url.pathname).toBe("wss://api.elevenlabs.io/v1/speech-to-text/realtime");
    expect(url.searchParams.get("model_id")).toBe("scribe_v2_realtime");
    expect(url.searchParams.get("audio_format")).toBe("pcm_16000");
    expect(url.searchParams.get("language_code")).toBe("en");
    expect(url.searchParams.get("commit_strategy")).toBe("manual");
    expect(url.searchParams.getAll("keyterms")).toEqual(["Wizard", "Jochemwhite_"]);
  });

  test("queues audio until the session starts, then commits and resolves with the transcript", async () => {
    const f = fakeSocket();
    const session = f.stt.open([]);
    session.push(new Uint8Array([1, 0, 2, 0]));
    expect(f.sent).toEqual([]);
    const done = session.finish();
    f.socket.serverSays({ message_type: "session_started", session_id: "s" });
    expect(f.sent).toEqual([
      { message_type: "input_audio_chunk", audio_base_64: Buffer.from([1, 0, 2, 0]).toString("base64"), commit: false, sample_rate: 16000 },
      { message_type: "input_audio_chunk", audio_base_64: "", commit: true, sample_rate: 16000 },
    ]);
    f.socket.serverSays({ message_type: "partial_transcript", text: "Hey wiz" });
    f.socket.serverSays({ message_type: "committed_transcript", text: "Hey, Wizard!" });
    expect(await done).toBe("Hey, Wizard!");
    expect(f.sent.at(-1)).toBe("closed");
  });

  test("too little audio is no words; an auth or quota error rejects", async () => {
    const quiet = fakeSocket();
    const s1 = quiet.stt.open([]);
    quiet.socket.serverSays({ message_type: "session_started" });
    const d1 = s1.finish();
    quiet.socket.serverSays({ message_type: "insufficient_audio_activity", error: "too quiet" });
    expect(await d1).toBe("");

    const broke = fakeSocket();
    const s2 = broke.stt.open([]);
    broke.socket.serverSays({ message_type: "session_started" });
    const d2 = s2.finish();
    broke.socket.serverSays({ message_type: "quota_exceeded", error: "no credits" });
    await expect(d2).rejects.toThrow("ElevenLabs refused speech-to-text: quota_exceeded (no credits)");
  });
});

describe("cleaning what was heard", () => {
  test("drops silence words, noise and lone fillers", () => {
    expect(cleanHeard("")).toBeNull();
    expect(cleanHeard("Thanks for watching!")).toBeNull();
    expect(cleanHeard("(coughs)")).toBeNull();
    expect(cleanHeard("Um.")).toBeNull();
    expect(cleanHeard("banana")).toBeNull();
  });

  test("keeps real lines, short ones to him included, and fixes his name", () => {
    expect(cleanHeard("Hey lizard, where are diamonds?")).toBe("Hey Wizard, where are diamonds?");
    expect(cleanHeard("Wizard!")).toBe("Wizard!");
    expect(cleanHeard("Help!")).toBe("Help!");
    expect(cleanHeard("thank you wizard [laughs]")).toBe("thank you wizard");
    expect(cleanHeard("a ".repeat(200))!.length).toBe(256);
  });
});

/** A fake speech-to-text whose sessions the test finishes by hand. */
function fakeStt() {
  const sessions: Array<{ keyterms: string[]; pcm: number[]; finished: boolean; aborted: boolean; partial?: (text: string) => void; resolve: (text: string) => void; reject: (err: Error) => void }> = [];
  const stt: WizardStt = {
    open(keyterms, onPartial) {
      let resolve!: (text: string) => void;
      let reject!: (err: Error) => void;
      const done = new Promise<string>((res, rej) => ((resolve = res), (reject = rej)));
      const rec = { keyterms, pcm: [] as number[], finished: false, aborted: false, ...(onPartial ? { partial: onPartial } : {}), resolve, reject };
      sessions.push(rec);
      const session: SttSession = {
        push: (pcm) => void rec.pcm.push(pcm.length),
        finish: () => ((rec.finished = true), done),
        abort: () => void (rec.aborted = true),
      };
      return session;
    },
  };
  return { stt, sessions };
}

function setup(opts: { stt?: WizardStt | null; hourlyLimit?: number; maxConcurrent?: number; line?: () => string | null } = {}) {
  const bridge = createMinecraftBridge({ resultTimeoutMs: 60_000, newRequestId: () => "req", now: () => 0, log: () => {} });
  const sent: Record<string, any>[] = [];
  const mod: MinecraftSocket = { send: (d: string) => (sent.push(JSON.parse(d)), d.length), close: () => {} };
  bridge.connect("smp", mod);
  const fromMod = (m: Record<string, unknown>) => bridge.handleMessage("smp", mod, JSON.stringify({ v: 1, timestamp: TS, ...m }));
  fromMod({ type: "hello", plugin_version: "1", server_version: "26.3", actions: [], online_players: [PLAYER] });
  const fake = fakeStt();
  const events: WizardHearingEvent[] = [];
  const cuts: string[] = [];
  createWizardHearing({
    bridge,
    stt: opts.stt === undefined ? fake.stt : opts.stt,
    hourlyLimit: opts.hourlyLimit ?? 100,
    ...(opts.maxConcurrent !== undefined ? { maxConcurrent: opts.maxConcurrent } : {}),
    now: () => 0,
    log: () => {},
    report: (e) => void events.push(e),
    speakingLine: () => (opts.line ? opts.line() : null),
    interrupt: (_s, _r, by) => (cuts.push(by), true),
  });
  const pcm = Buffer.from(new Uint8Array(6400)).toString("base64");
  const hear = (utterance: number, seq: number, extra: Record<string, unknown> = {}, player = PLAYER) =>
    fromMod({ type: "wizard.hear", player, data: { request_id: "req-1", utterance, seq, pcm, ...extra } });
  return { sent, fromMod, hear, events, cuts, sessions: fake.sessions };
}

describe("wizard hearing", () => {
  test("streams an utterance into one session and sends the cleaned text back as wizard.heard", async () => {
    const t = setup();
    t.hear(0, 0);
    t.hear(0, 1);
    t.hear(0, 2, { pcm: "", end: true, reason: "silence", looking: true });
    expect(t.sessions).toHaveLength(1);
    expect(t.sessions[0]!.keyterms).toEqual(["Wizard", "Jochemwhite_"]);
    expect(t.sessions[0]!.pcm).toEqual([6400, 6400]);
    expect(t.sessions[0]!.finished).toBe(true);
    t.sessions[0]!.resolve("Hey lizard, any diamonds near?");
    await tick();
    expect(t.sent.at(-1)).toEqual({ type: "wizard.heard", request_id: "req-1", player_uuid: PLAYER.uuid, utterance: 0, text: "Hey Wizard, any diamonds near?", looking: true });
    expect(t.events.at(-1)).toMatchObject({ stage: "heard_voice", speaker: "Jochemwhite_", message: "Hey Wizard, any diamonds near?", detail: "0.4 s" });
  });

  test("noise sends nothing back", async () => {
    const t = setup();
    t.hear(0, 0, { end: true });
    t.sessions[0]!.resolve("Thanks for watching.");
    await tick();
    expect(t.sent.filter((m) => m.type === "wizard.heard")).toEqual([]);
    expect(t.events.at(-1)).toMatchObject({ stage: "voice_dropped" });
  });

  test("two people talking at once get a session each", async () => {
    const t = setup();
    const coen = { uuid: "5b1d5a4e-7c35-4b6e-9a51-2a3f3c0f4b11", name: "Coen" };
    t.hear(0, 0);
    t.hear(0, 0, {}, coen);
    expect(t.sessions).toHaveLength(2);
    t.hear(0, 1, { end: true }, coen);
    t.sessions[1]!.resolve("give me some bread please");
    await tick();
    expect(t.sent.at(-1)).toMatchObject({ type: "wizard.heard", player_uuid: coen.uuid, text: "give me some bread please" });
  });

  test("over the hourly limit or with too many talking at once, an utterance is dropped quietly", () => {
    const t = setup({ hourlyLimit: 1 });
    t.hear(0, 0, { end: true });
    t.hear(1, 0);
    t.hear(1, 1, { end: true });
    expect(t.sessions).toHaveLength(1);
    expect(t.events.at(-1)).toMatchObject({ stage: "voice_dropped", detail: "hourly limit of 1 utterances reached" });

    const busy = setup({ maxConcurrent: 1 });
    busy.hear(0, 0);
    busy.hear(0, 0, {}, { uuid: "5b1d5a4e-7c35-4b6e-9a51-2a3f3c0f4b11", name: "Coen" });
    expect(busy.sessions).toHaveLength(1);
  });

  test("without speech-to-text nothing is opened", () => {
    const t = setup({ stt: null });
    t.hear(0, 0, { end: true });
    expect(t.events.at(-1)).toMatchObject({ stage: "voice_dropped" });
  });

  test("the visit ending or the server going away drops what is still being said", () => {
    const t = setup();
    t.hear(0, 0);
    t.fromMod({ type: "wizard.done", player: PLAYER, data: { request_id: "req-1", completed: true } });
    expect(t.sessions[0]!.aborted).toBe(true);
  });

  test("a newer utterance from the same player ends an older one left open", () => {
    const t = setup();
    t.hear(0, 0);
    t.hear(1, 0);
    expect(t.sessions[0]!.aborted).toBe(true);
    expect(t.sessions).toHaveLength(2);
  });
});


describe("his own echo and being talked over", () => {
  const LINE = "Ah, Jochem! Diamonds lie deep, below the lava lakes, where only the brave dig.";

  test("his own words through a microphone are echo; real words are not", () => {
    expect(isEcho("diamonds lie deep below the lava", LINE)).toBe(true);
    expect(isEcho("Ah Jochem diamonds lie deep below the lava lakes", LINE)).toBe(true);
    expect(isEcho("wait, I already have diamonds", LINE)).toBe(false);
  });

  test("two or more new words stop him; a stray word or a yeah does not", () => {
    expect(isBargeIn("diamonds lie deeep", LINE)).toBe(false);
    expect(isBargeIn("yeah", LINE)).toBe(false);
    expect(isBargeIn("no wait stop", LINE)).toBe(true);
    expect(isBargeIn("deep below the lava no wait", LINE)).toBe(true);
  });

  test("real words over his voice interrupt him once; his own echo is dropped at the end", async () => {
    const t = setup({ line: () => LINE });
    t.hear(0, 0, { during_speech: true });
    t.sessions[0]!.partial!("diamonds lie deep");
    expect(t.cuts).toEqual([]);
    t.sessions[0]!.partial!("diamonds lie deep no wait");
    t.sessions[0]!.partial!("diamonds lie deep no wait stop");
    expect(t.cuts).toEqual(["Jochemwhite_"]);

    t.hear(1, 0, { during_speech: true, end: true });
    t.sessions[1]!.resolve("below the lava lakes where only the brave dig");
    await tick();
    expect(t.events.at(-1)).toMatchObject({ stage: "voice_dropped" });
    expect(t.sent.filter((m) => m.type === "wizard.heard")).toHaveLength(0);
  });

  test("not during his speech: no echo check, no interrupt", async () => {
    const t = setup({ line: () => LINE });
    t.hear(0, 0, { end: true });
    expect(t.sessions[0]!.partial).toBeUndefined();
    t.sessions[0]!.resolve("diamonds lie deep below the lava lakes");
    await tick();
    expect(t.sent.filter((m) => m.type === "wizard.heard")).toHaveLength(1);
  });
});
