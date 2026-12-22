import { describe, expect, test } from "bun:test";
import type { WorkflowOverlayCommand } from "@repo/schemas/workflow-overlay";
import type { TwitchApi } from "@repo/twitch-api";
import { twitchRaid } from "@repo/workflows/catalog/twitch";
import type { OverlayDelivery, StepContext, StepServices } from "../types";
import { pickClip, playClipHandler } from "./play-clip";
import { playSoundHandler, playVideoHandler } from "./play-media";
import { showMessageHandler } from "./show-message";

const PLAYER = "0f6b7a52-3c1d-4e8f-9a2b-6c5d4e3f2a1b";
const ctx: StepContext = {
  userId: "33333333-3333-4333-8333-333333333333",
  broadcasterId: "12345",
  runId: "11111111-1111-4111-8111-111111111111",
  seq: 2,
  tries: 0,
  idempotencyKey: "x",
  test: false,
  chainDepth: 0,
  chatterId: null,
  starterId: null,
};
const scope = { event: twitchRaid.sample.data, steps: {} };

function clip(id: string, duration: number) {
  return { id, title: `Clip ${id}`, broadcaster_name: "Raider", duration };
}

function services(opts: { clips?: ReturnType<typeof clip>[]; player?: boolean; delivery?: OverlayDelivery } = {}) {
  const sent: WorkflowOverlayCommand[] = [];
  const calls: unknown[] = [];
  const twitch = {
    clips: {
      getClips: async (params: unknown) => {
        calls.push(params);
        return { data: opts.clips ?? [] };
      },
    },
  } as unknown as TwitchApi;
  const s: StepServices = {
    twitch: () => twitch,
    rememberSentMessage: async () => {},
    discordWebhook: async () => ({ id: "" }),
    overlay: {
      isPlayer: async () => opts.player ?? true,
      send: async (_u, command) => {
        sent.push(command);
        return opts.delivery ?? "delivered";
      },
    },
  };
  return { s, sent, calls, twitch };
}

describe("overlay steps", () => {
  test("pickClip skips long clips and asks for the period", async () => {
    const { twitch, calls } = services({ clips: [clip("long", 90), clip("short", 20)] });
    const picked = await pickClip(twitch, "300", "7d", 60, Date.parse("2026-12-17T00:00:00Z"), () => 0);
    expect(picked).toEqual({ id: "short", title: "Clip short", broadcasterName: "Raider", durationSeconds: 20 });
    expect(calls[0]).toEqual({ broadcaster_id: "300", first: 50, started_at: "2026-12-10T00:00:00.000Z", ended_at: "2026-12-17T00:00:00.000Z" });
  });

  test("pickClip looks at the whole period up to now; all time has no dates", async () => {
    const now = Date.parse("2026-12-17T00:00:00Z");
    const { twitch, calls } = services();
    for (const period of ["30d", "90d", "365d", "all"] as const) await pickClip(twitch, "300", period, 60, now);
    const until = { broadcaster_id: "300", first: 50, ended_at: "2026-12-17T00:00:00.000Z" };
    expect(calls).toEqual([
      { ...until, started_at: "2026-11-17T00:00:00.000Z" },
      { ...until, started_at: "2026-09-18T00:00:00.000Z" },
      { ...until, started_at: "2025-12-17T00:00:00.000Z" },
      { broadcaster_id: "300", first: 50 },
    ]);
  });

  test("play clip sends the raider's clip with a caption", async () => {
    const { s, sent } = services({ clips: [clip("abc", 30)] });
    const config = { overlayItemId: PLAYER, channelId: "{{ event.from.id }}", caption: "Go see {{ event.from.name }}", period: "90d", maxClipSeconds: 60, whenNoClip: "caption" };
    const result = await playClipHandler.run({ config, scope, ctx, services: s });
    expect(result).toEqual({ ok: true, message: 'Played "Clip abc"' });
    expect(sent[0]).toMatchObject({ command: "play_clip", itemId: PLAYER, caption: "Go see SampleViewer", maxDurationMs: 33_000 });
  });

  test("no clips: the caption alone, or a skip", async () => {
    const config = { overlayItemId: PLAYER, channelId: "", caption: "Hi", period: "all", maxClipSeconds: 60, whenNoClip: "caption" };
    const a = services();
    await playClipHandler.run({ config, scope, ctx, services: a.s });
    expect(a.sent[0]).toMatchObject({ command: "show_message", text: "Hi" });
    const b = services();
    expect(await playClipHandler.run({ config: { ...config, whenNoClip: "skip" }, scope, ctx, services: b.s })).toEqual({
      skip: "That channel has no clips to play.",
    });
  });

  test("a sound and a video go out with their volume, a video with its caption and limit", async () => {
    const { s, sent } = services();
    const sound = { overlayItemId: PLAYER, soundUrl: "https://cdn.example.test/horn.mp3", volume: 40 };
    expect(await playSoundHandler.run({ config: sound, scope, ctx, services: s })).toEqual({ ok: true, message: "Played the sound in your overlay" });
    const video = { overlayItemId: PLAYER, videoUrl: "https://cdn.example.test/hype.mp4", caption: "Hi {{ event.from.name }}", volume: 100, maxSeconds: 20 };
    await playVideoHandler.run({ config: video, scope, ctx, services: s });
    expect(sent).toMatchObject([
      { command: "play_sound", itemId: PLAYER, soundUrl: sound.soundUrl, volume: 0.4, maxDurationMs: 60_000 },
      { command: "play_video", videoUrl: video.videoUrl, caption: "Hi SampleViewer", volume: 1, maxDurationMs: 20_000 },
    ]);
  });

  test("a removed player or a closed overlay skips the step", async () => {
    const config = { overlayItemId: PLAYER, text: "Hello", imageUrl: "", seconds: 5 };
    expect(await showMessageHandler.run({ config, scope, ctx, services: services({ player: false }).s })).toEqual({
      skip: "The Workflow player was removed or hidden. Pick a player again.",
    });
    expect(await showMessageHandler.run({ config, scope, ctx, services: services({ delivery: "not_open" }).s })).toEqual({
      skip: "Your overlay wasn't open in OBS.",
    });
    const ok = services();
    expect(await showMessageHandler.run({ config, scope, ctx, services: ok.s })).toEqual({ ok: true, message: "Showed it in your overlay" });
    expect(ok.sent[0]).toMatchObject({ command: "show_message", text: "Hello", imageUrl: null, maxDurationMs: 5000 });
  });
});
