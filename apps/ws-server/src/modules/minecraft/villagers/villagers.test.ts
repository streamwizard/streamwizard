import { describe, expect, test } from "bun:test";
import { backendToModSchema } from "@repo/schemas/minecraft/bridge";
import type { BridgeTap, OtherMessage } from "../bridge";
import { GUEST, JOCHEM } from "../test-fakes";
import type { PlayerLink } from "../rewards-store";
import { createVillagerChatDirector, voiceFor } from "./director";
import { chatLine, chatRemoval, cleanText } from "./filter";

const TS = "2026-11-15T12:00:00.000Z";
const VILLAGE = "-12,34";
const OTHER_VILLAGE = "40,-7";

function message(text: string, extra: Record<string, unknown> = {}, fragments?: { type: string; text: string }[]) {
  return {
    broadcaster_user_id: "122604941",
    broadcaster_user_login: "jochemwhite",
    broadcaster_user_name: "Jochemwhite",
    chatter_user_id: "900",
    chatter_user_login: "kaasboer",
    chatter_user_name: "KaasBoer",
    message_id: `m-${Math.random()}`,
    message: { text, fragments: fragments ?? [{ type: "text", text }] },
    color: "#fff",
    badges: [],
    message_type: "text",
    ...extra,
  };
}

describe("which chat lines a villager says", () => {
  test("plain words pass, cleaned", () => {
    expect(chatLine(message("  hallo   dorpje <b>daar</b> "))?.text).toBe("hallo dorpje bdaar/b");
  });

  test("emotes and cheermotes are dropped; emote-only lines are skipped", () => {
    const frags = [
      { type: "text", text: "wat een " },
      { type: "emote", text: "Kappa" },
      { type: "text", text: " dorp" },
    ];
    expect(chatLine(message("wat een Kappa dorp", {}, frags))?.text).toBe("wat een dorp");
    expect(chatLine(message("Kappa", {}, [{ type: "emote", text: "Kappa" }]))).toBeNull();
    expect(chatLine(message("Cheer100", {}, [{ type: "cheermote", text: "Cheer100" }]))).toBeNull();
  });

  test("links, commands, bots and the other channel's shared chat are skipped", () => {
    expect(chatLine(message("kijk https://evil.example/x"))).toBeNull();
    expect(chatLine(message("follow me on twitch.tv/someone"))).toBeNull();
    expect(chatLine(message("!discord"))).toBeNull();
    expect(chatLine(message("hallo allemaal", { chatter_user_login: "Nightbot" }))).toBeNull();
    expect(chatLine(message("hoi", { source_broadcaster_user_id: "555" }))).toBeNull();
    expect(chatLine(message("hoi", { source_broadcaster_user_id: "122604941" }))?.text).toBe("hoi");
    expect(chatLine(message("?? !!"))).toBeNull();
  });

  test("long lines are cut at a word", () => {
    const text = cleanText("woord ".repeat(60));
    expect(text.length).toBeLessThanOrEqual(140);
    expect(text.endsWith("woord")).toBe(true);
  });

  test("moderation events become removals", () => {
    expect(chatRemoval("channel.chat.clear", {})).toEqual({ kind: "all" });
    expect(chatRemoval("channel.chat.message_delete", { message_id: "m1" })).toEqual({ kind: "message", id: "m1" });
    expect(chatRemoval("channel.chat.clear_user_messages", { target_user_id: "900", target_user_login: "KaasBoer" })).toEqual({ kind: "user", login: "kaasboer", userId: "900" });
    expect(chatRemoval("channel.chat.message", {})).toBeNull();
  });
});

function harness(opts: { links?: PlayerLink[]; hourlyChars?: number; tts?: boolean } = {}) {
  const links = opts.links ?? [JOCHEM, GUEST];
  const taps: BridgeTap[] = [];
  const sent: OtherMessage[] = [];
  const spoken: Array<{ voice: string; text: string }> = [];
  let now = Date.parse(TS);
  const director = createVillagerChatDirector({
    bridge: {
      send(_serverId: string, msg: OtherMessage) {
        // What we send must be valid for the mod
        expect(backendToModSchema.safeParse(msg).success).toBe(true);
        sent.push(msg);
        return true;
      },
      tap(listener: BridgeTap) {
        taps.push(listener);
        return () => {};
      },
    },
    links: { linkByPlayer: async (_s, uuid) => links.find((l) => l.playerUuid === uuid.toLowerCase()) ?? null },
    tts:
      opts.tts === false
        ? null
        : (voice) =>
            async function* (text) {
              spoken.push({ voice, text });
              yield new Int16Array(960);
            },
    voices: ["voice-a", "voice-b", "voice-c"],
    enabled: true,
    gapMs: 8000,
    hourlyChars: opts.hourlyChars ?? 5000,
    now: () => now,
    log: () => {},
  });
  const frame = (msg: Record<string, unknown>) => {
    for (const tap of taps) tap({ kind: "in", serverId: "smp", raw: JSON.stringify({ v: 1, timestamp: TS, ...msg }) });
  };
  const presence = (villages: { village: string; players: string[] }[]) => frame({ type: "village.presence", villages });
  const says = () => sent.filter((m) => m.type === "villager.say") as Extract<OtherMessage, { type: "villager.say" }>[];
  const done = (streamId: string, village = VILLAGE, spokenLine = true) => frame({ type: "villager.done", village, stream_id: streamId, spoken: spokenLine });
  const settle = () => new Promise((resolve) => setTimeout(resolve, 5));
  const advance = (ms: number) => {
    now += ms;
  };
  return { director, sent, spoken, presence, says, done, settle, advance };
}

describe("villager chat", () => {
  test("only chat of a streamer standing in a village is said, with voice", async () => {
    const h = harness();
    h.director.chat(JOCHEM.userId, "channel.chat.message", message("te vroeg"));
    h.presence([{ village: VILLAGE, players: [JOCHEM.playerUuid] }]);
    await h.settle(); // the link is read
    h.director.chat(JOCHEM.userId, "channel.chat.message", message("hallo dorp"));
    h.director.chat(GUEST.userId, "channel.chat.message", message("ik sta er niet"));
    h.director.tick();
    await h.settle();
    expect(h.says().map((s) => s.text)).toEqual(["hallo dorp"]);
    expect(h.says()[0]).toMatchObject({ village: VILLAGE, chatter: "KaasBoer", audio: true, stream_id: `villager:${VILLAGE}:0` });
    expect(h.sent.some((m) => m.type === "audio.end" && m.stream_id === `villager:${VILLAGE}:0`)).toBe(true);
  });

  test("two streamers in one village take turns, newest line first, paced by the gap and villager.done", async () => {
    const h = harness();
    h.presence([{ village: VILLAGE, players: [JOCHEM.playerUuid, GUEST.playerUuid] }]);
    await h.settle();
    h.director.chat(JOCHEM.userId, "channel.chat.message", message("jochem een"));
    h.director.chat(JOCHEM.userId, "channel.chat.message", message("jochem twee"));
    h.director.chat(GUEST.userId, "channel.chat.message", message("gast een"));
    h.director.tick();
    const first = h.says()[0]!;
    // Busy: nothing new until villager.done, and then not before the gap
    h.advance(9000);
    h.director.tick();
    expect(h.says()).toHaveLength(1);
    h.done(first.stream_id);
    h.advance(2000);
    h.director.tick();
    const second = h.says()[1]!;
    h.done(second.stream_id);
    h.advance(8000);
    h.director.tick();
    const texts = h.says().map((s) => s.text);
    // Sorted by user id: GUEST (18ec...) before JOCHEM (453c...)
    expect(texts).toEqual(["gast een", "jochem twee", "jochem een"]);
  });

  test("each village speaks on its own", async () => {
    const h = harness();
    h.presence([
      { village: VILLAGE, players: [JOCHEM.playerUuid] },
      { village: OTHER_VILLAGE, players: [GUEST.playerUuid] },
    ]);
    await h.settle();
    h.director.chat(JOCHEM.userId, "channel.chat.message", message("hier"));
    h.director.chat(GUEST.userId, "channel.chat.message", message("daar"));
    h.director.tick();
    expect(h.says().map((s) => [s.village, s.text])).toEqual([
      [VILLAGE, "hier"],
      [OTHER_VILLAGE, "daar"],
    ]);
  });

  test("stale lines, deleted lines and cleared chat are not said", async () => {
    const h = harness();
    h.presence([{ village: VILLAGE, players: [JOCHEM.playerUuid] }]);
    await h.settle();
    h.director.chat(JOCHEM.userId, "channel.chat.message", message("oud nieuws"));
    h.advance(25_000);
    const bad = message("weg ermee");
    h.director.chat(JOCHEM.userId, "channel.chat.message", bad);
    h.director.chat(JOCHEM.userId, "channel.chat.message_delete", { message_id: bad.message_id });
    h.director.chat(JOCHEM.userId, "channel.chat.message", message("spam", { chatter_user_id: "901", chatter_user_login: "spammer" }));
    h.director.chat(JOCHEM.userId, "channel.chat.clear_user_messages", { target_user_id: "901", target_user_login: "spammer" });
    h.director.tick();
    expect(h.says()).toHaveLength(0);
    h.director.chat(JOCHEM.userId, "channel.chat.message", message("nog een"));
    h.director.chat(JOCHEM.userId, "channel.chat.clear", {});
    h.director.tick();
    expect(h.says()).toHaveLength(0);
  });

  test("a streamer who walked out of the village loses their turn", async () => {
    const h = harness();
    h.presence([{ village: VILLAGE, players: [JOCHEM.playerUuid] }]);
    await h.settle();
    h.director.chat(JOCHEM.userId, "channel.chat.message", message("ben er zo"));
    h.presence([]);
    h.director.tick();
    expect(h.says()).toHaveLength(0);
  });

  test("the hourly character budget stops the voice", async () => {
    const h = harness({ hourlyChars: 12 });
    h.presence([{ village: VILLAGE, players: [JOCHEM.playerUuid] }]);
    await h.settle();
    h.director.chat(JOCHEM.userId, "channel.chat.message", message("tien tekens"));
    h.director.tick();
    h.done(h.says()[0]!.stream_id);
    h.advance(9000);
    h.director.chat(JOCHEM.userId, "channel.chat.message", message("nog tien!!"));
    h.director.tick();
    expect(h.says()).toHaveLength(1);
    // An hour later there is room again
    h.advance(3_600_000);
    h.director.chat(JOCHEM.userId, "channel.chat.message", message("weer ruimte"));
    h.director.tick();
    expect(h.says()).toHaveLength(2);
  });

  test("without a voice the line is only shown", async () => {
    const h = harness({ tts: false });
    h.presence([{ village: VILLAGE, players: [JOCHEM.playerUuid] }]);
    await h.settle();
    h.director.chat(JOCHEM.userId, "channel.chat.message", message("stil"));
    h.director.tick();
    expect(h.says()[0]?.audio).toBe(false);
    expect(h.sent.some((m) => m.type === "audio.chunk")).toBe(false);
  });

  test("a chatter keeps their voice", async () => {
    const h = harness();
    expect(voiceFor("900", ["a", "b", "c"])).toBe(voiceFor("900", ["a", "b", "c"])!);
    h.presence([{ village: VILLAGE, players: [JOCHEM.playerUuid] }]);
    await h.settle();
    for (let i = 0; i < 2; i++) {
      h.director.chat(JOCHEM.userId, "channel.chat.message", message(`regel ${i}`));
      h.director.tick();
      await h.settle();
      h.done(h.says()[i]!.stream_id);
      h.advance(9000);
    }
    expect(h.spoken).toHaveLength(2);
    expect(h.spoken[0]!.voice).toBe(h.spoken[1]!.voice);
    expect(h.spoken[0]!.voice).toBe(voiceFor("900", ["voice-a", "voice-b", "voice-c"])!);
  });

  test("a line no villager could say frees the village", async () => {
    const h = harness();
    h.presence([{ village: VILLAGE, players: [JOCHEM.playerUuid] }]);
    await h.settle();
    h.director.chat(JOCHEM.userId, "channel.chat.message", message("een"));
    h.director.tick();
    h.done(h.says()[0]!.stream_id, VILLAGE, false);
    h.director.chat(JOCHEM.userId, "channel.chat.message", message("twee"));
    h.advance(8000);
    h.director.tick();
    expect(h.says().map((s) => s.text)).toEqual(["een", "twee"]);
  });
});
