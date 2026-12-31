import { describe, expect, test } from "bun:test";
import type { OverlayLiveOpResult } from "@repo/schemas/overlay-live";
import type { WorkflowOverlayCommand } from "@repo/schemas/workflow-overlay";
import type { TwitchApi } from "@repo/twitch-api";
import { twitchRaid } from "@repo/workflows/catalog/twitch";
import { ctx, servicesWith } from "../twitch/test-kit";
import type { OverlayDelivery, StepServices } from "../types";
import { controlTimerHandler, setTextHandler, setVisibilityHandler } from "./change-element";
import { pickClip, playClipHandler } from "./play-clip";
import { playSoundHandler, playVideoHandler } from "./play-media";
import { showMessageHandler } from "./show-message";
import { fakeState } from "../state/fake-state";

const PLAYER = "0f6b7a52-3c1d-4e8f-9a2b-6c5d4e3f2a1b";
const scope = { event: twitchRaid.sample.data, steps: {} };

function clip(id: string, duration: number) {
  return {
    id,
    title: `Clip ${id}`,
    broadcaster_name: "Raider",
    duration,
    url: `https://clips.twitch.tv/${id}`,
    creator_id: "77",
    creator_name: "Clipper",
    game_id: "509658",
    view_count: 1234,
    created_at: "2026-12-16T23:30:00Z",
  };
}

function services(opts: { game?: () => string; download?: () => string | null; clips?: ReturnType<typeof clip>[]; player?: boolean; delivery?: OverlayDelivery; changed?: OverlayLiveOpResult["outcome"] } = {}) {
  const changes: unknown[] = [];
  const changeIds: string[] = [];
  const sent: WorkflowOverlayCommand[] = [];
  const calls: unknown[] = [];
  const twitch = {
    clips: {
      getClips: async (params: unknown) => {
        calls.push(params);
        return { data: opts.clips ?? [] };
      },
      getClipDownloadUrl: async (params: { clip_id: string }) => {
        calls.push(params);
        return { data: [{ clip_id: params.clip_id, landscape_download_url: opts.download?.() ?? null, portrait_download_url: null }] };
      },
    },
    search: { lookupGame: async (id: string) => ({ id, name: opts.game?.() ?? "Just Chatting" }) },
  } as unknown as TwitchApi;
  const s: StepServices = {
    ...servicesWith({}),
    twitch: () => twitch,
    overlay: {
      playerScene: async () => ((opts.player ?? true) ? "scene" : null),
      send: async (_u, _scene, command) => {
        sent.push(command);
        return opts.delivery ?? "delivered";
      },
      change: async (userId, itemId, change, changeId) => {
        changes.push([userId, itemId, change]);
        changeIds.push(changeId);
        return opts.changed ?? "ok";
      },
    },
    state: fakeState().state,
  };
  return { s, sent, calls, twitch, changes, changeIds };
}

describe("overlay steps", () => {
  test("pickClip skips long clips and asks for the period", async () => {
    const { twitch, calls } = services({ clips: [clip("long", 90), clip("short", 20)] });
    const picked = await pickClip(twitch, "300", "7d", 60, Date.parse("2026-12-17T00:00:00Z"), () => 0);
    expect(picked?.id).toBe("short");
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
    expect(result).toEqual({
      ok: true,
      message: 'Played "Clip abc"',
      outputs: {
        title: "Clip abc",
        game: "Just Chatting",
        seconds: 30,
        views: 1234,
        date: "2026-12-16",
        url: "https://clips.twitch.tv/abc",
        name: "Clipper",
        id: "77",
      },
    });
    expect(sent[0]).toMatchObject({ command: "play_clip", itemId: PLAYER, caption: "Go see SampleViewer", maxDurationMs: 33_000 });
  });

  test("the caption can use the clip it plays, and falls back without one", async () => {
    const caption = `{{ steps.${ctx.nodeId}.title | "No clip yet" }} ({{ steps.${ctx.nodeId}.seconds | "0" }}s) by {{ steps.${ctx.nodeId}.name | "nobody" }} on {{ steps.${ctx.nodeId}.date | "no day" }}`;
    const config = { overlayItemId: PLAYER, channelId: "300", caption, period: "90d", maxClipSeconds: 60, whenNoClip: "caption" };
    const a = services({ clips: [clip("abc", 29.6)] });
    // Made at 23:30 UTC: the next day in Amsterdam.
    await playClipHandler.run({ config, scope: { ...scope, timeZone: "Europe/Amsterdam" }, ctx, services: a.s });
    expect(a.sent[0]).toMatchObject({ caption: "Clip abc (30s) by Clipper on 2026-12-17" });
    const b = services();
    await playClipHandler.run({ config, scope, ctx, services: b.s });
    expect(b.sent[0]).toMatchObject({ command: "show_message", text: "No clip yet (0s) by nobody on no day" });
  });

  test("a clip plays without its category when Twitch doesn't give it", async () => {
    const config = { overlayItemId: PLAYER, channelId: "300", caption: "", period: "90d", maxClipSeconds: 60, whenNoClip: "caption" };
    const game = () => {
      throw new Error("away");
    };
    const { s, sent } = services({ clips: [clip("abc", 30)], game });
    expect(await playClipHandler.run({ config, scope, ctx, services: s })).toMatchObject({ ok: true, outputs: { title: "Clip abc", game: null } });
    expect(sent).toHaveLength(1);
  });

  test("a clip goes out with its MP4, or without one when Twitch gives none", async () => {
    const config = { overlayItemId: PLAYER, channelId: "300", caption: "", period: "90d", maxClipSeconds: 60, whenNoClip: "caption" };
    const url = "https://clips.example.test/a.mp4?Signature=x";
    const refused = (status: number) => () => {
      throw Object.assign(new Error("refused"), { isAxiosError: true, response: { status } });
    };
    for (const [download, downloadUrl] of [[() => url, url], [() => null, null], [() => "http://clips.example.test/a.mp4", null], [refused(401), null], [refused(503), null]] as const) {
      const { s, sent, calls } = services({ clips: [clip("abc", 30)], download });
      expect(await playClipHandler.run({ config, scope, ctx, services: s })).toMatchObject({ ok: true, message: 'Played "Clip abc"' });
      expect(calls[1]).toEqual({ broadcaster_id: "300", editor_id: "300", clip_id: "abc" });
      expect(sent[0]).toMatchObject({ command: "play_clip", clip: { id: "abc", downloadUrl } });
    }
  });

  test("no clips: the caption alone, or a skip", async () => {
    const config = { overlayItemId: PLAYER, channelId: "", caption: "Hi", period: "all", maxClipSeconds: 60, whenNoClip: "caption" };
    const a = services();
    // Every value is there but empty, so a later step that uses one still runs.
    expect(await playClipHandler.run({ config, scope, ctx, services: a.s })).toEqual({
      ok: true,
      message: "No clips to play; showed the caption",
      outputs: { title: null, game: null, seconds: null, views: null, date: null, url: null, name: null, id: null },
    });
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

describe("steps that change an element", () => {
  const change = async (handler: typeof setTextHandler, config: Record<string, unknown>, changed?: OverlayLiveOpResult["outcome"]) => {
    const { s, changes } = services({ changed });
    const result = await handler.run({ config: { elementId: PLAYER, ...config }, scope, ctx, services: s });
    expect(changes).toMatchObject([[ctx.userId, PLAYER, {}]]);
    return [(changes[0] as unknown[])[2], result];
  };

  test("show, hide and switch", async () => {
    expect(await change(setVisibilityHandler, { action: "toggle" })).toEqual([{ op: "toggle" }, { ok: true, message: "Switched the element" }]);
  });

  test("a text is filled in; an empty setting puts the designed one back", async () => {
    expect(await change(setTextHandler, { text: "Last raid: {{ event.from.name }}" })).toEqual([
      { op: "set_text", text: "Last raid: SampleViewer" },
      { ok: true, message: "Changed the text to: Last raid: SampleViewer" },
    ]);
    expect(await change(setTextHandler, { text: "" })).toEqual([{ op: "set_text", text: null }, { ok: true, message: "Put the text back" }]);
  });

  test("every change carries the step's key, so a step that runs again changes it once", async () => {
    const { s, changeIds } = services();
    await setVisibilityHandler.run({ config: { elementId: PLAYER, action: "toggle" }, scope, ctx: { ...ctx, idempotencyKey: "run:3" }, services: s });
    expect(changeIds).toEqual(["run:3"]);
  });

  test("a timer gets time added or taken off in ms", async () => {
    expect(await change(controlTimerHandler, { action: "add", seconds: 90 })).toEqual([{ op: "timer_add", ms: 90_000 }, { ok: true, message: expect.stringContaining("Added") }]);
    expect((await change(controlTimerHandler, { action: "remove", seconds: 30 }))[0]).toEqual({ op: "timer_add", ms: -30_000 });
    expect((await change(controlTimerHandler, { action: "start", seconds: 60 }))[0]).toEqual({ op: "timer_start" });
  });

  test("an element that is gone or a timer that counts by itself skips the step", async () => {
    expect((await change(setVisibilityHandler, { action: "show" }, "gone"))[1]).toEqual({ skip: "That element isn't in your overlays any more. Pick another one." });
    expect((await change(controlTimerHandler, { action: "start", seconds: 60 }, "not_started_by_workflow"))[1]).toMatchObject({ skip: expect.stringContaining("counts by itself") });
  });
});
