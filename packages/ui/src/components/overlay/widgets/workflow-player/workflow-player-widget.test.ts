import { describe, expect, test } from "bun:test";
import type { WorkflowOverlayCommand } from "@repo/schemas/workflow-overlay";
import {
  EMPTY_PLAYER_QUEUE,
  WORKFLOW_PLAYER_LIMITS,
  advanceQueue,
  clipEmbedUrl,
  clipFadeOutMs,
  commandFromFrame,
  createDefaultWorkflowPlayerWidgetConfig,
  enqueueCommand,
  isSoundCommand,
  normalizeWorkflowPlayerWidgetConfig,
  type PlayerQueue,
} from "./workflow-player-config";

const ITEM = "11111111-1111-4111-8111-111111111111";
const RUN = "22222222-2222-4222-8222-222222222222";

function message(seq: number, itemId = ITEM): WorkflowOverlayCommand {
  return { command: "show_message", itemId, runId: RUN, seq, test: false, maxDurationMs: 5000, text: `m${seq}`, imageUrl: null };
}

describe("normalizeWorkflowPlayerWidgetConfig", () => {
  test("defaults for empty input, bad fields fall back one by one", () => {
    expect(normalizeWorkflowPlayerWidgetConfig(null)).toEqual(createDefaultWorkflowPlayerWidgetConfig());
    const cfg = normalizeWorkflowPlayerWidgetConfig({ fontSize: 999, color: "red", captionPosition: "top", muteClips: true });
    expect(cfg.fontSize).toBe(32);
    expect(cfg.color).toBe("#ffffff");
    expect(cfg.captionPosition).toBe("top");
    expect(cfg.muteClips).toBe(true);
    // A player from before the animations gets the defaults.
    expect(cfg.animationIn).toBe("fade_in");
    expect(normalizeWorkflowPlayerWidgetConfig({ animationIn: "explode", animationOut: "none" })).toMatchObject({
      animationIn: "fade_in",
      animationOut: "none",
    });
  });
});

describe("commandFromFrame", () => {
  test("takes only valid workflow.overlay frames for this item", () => {
    expect(commandFromFrame({ type: "workflow.overlay", payload: message(1) }, ITEM)).toMatchObject({ seq: 1 });
    expect(commandFromFrame({ type: "workflow.overlay", payload: message(1, RUN) }, ITEM)).toBeNull();
    expect(commandFromFrame({ type: "workflow.overlay", payload: { ...message(1), imageUrl: "http://x.test/a.png" } }, ITEM)).toBeNull();
    expect(commandFromFrame({ type: "channel.follow", payload: message(1) }, ITEM)).toBeNull();
    expect(commandFromFrame(null, ITEM)).toBeNull();
  });
});

test("a clip from an engine that sends no MP4 address still plays", () => {
  const clip = { id: "Slug", title: "Best moment", broadcasterName: "Raider", durationSeconds: 20 };
  const read = (extra: object) =>
    commandFromFrame({ type: "workflow.overlay", payload: { command: "play_clip", itemId: ITEM, runId: RUN, seq: 1, maxDurationMs: 23_000, caption: "", clip: { ...clip, ...extra } } }, ITEM);
  expect(read({})).toMatchObject({ clip: { downloadUrl: null } });
  expect(read({ downloadUrl: "https://clips.example.test/a.mp4" })).toMatchObject({ clip: { downloadUrl: "https://clips.example.test/a.mp4" } });
  expect(read({ downloadUrl: "javascript:alert(1)" })).toBeNull();
});

describe("sounds and videos", () => {
  const base = { itemId: ITEM, runId: RUN, seq: 1, test: false, maxDurationMs: 60_000, volume: 0.5 };

  test("take a file over https and a volume from 0 to 1", () => {
    const sound = { ...base, command: "play_sound", soundUrl: "https://cdn.example.test/a.mp3" };
    const read = (payload: unknown) => commandFromFrame({ type: "workflow.overlay", payload }, ITEM);
    expect(read(sound)).toMatchObject({ command: "play_sound", volume: 0.5 });
    expect(read({ ...base, command: "play_video", videoUrl: "https://cdn.example.test/a.mp4", caption: "Hi" })).toMatchObject({ caption: "Hi" });
    expect(read({ ...sound, soundUrl: "http://cdn.example.test/a.mp3" })).toBeNull();
    expect(read({ ...sound, volume: 80 })).toBeNull();
  });

  test("only a sound goes in the line for sounds", () => {
    expect(isSoundCommand({ ...base, command: "play_sound", soundUrl: "https://cdn.example.test/a.mp3" })).toBe(true);
    expect(isSoundCommand(message(1))).toBe(false);
  });
});

describe("player queue", () => {
  test("plays in order, drops repeats of the same run step", () => {
    let q = enqueueCommand(EMPTY_PLAYER_QUEUE, message(1));
    q = enqueueCommand(q, message(2));
    q = enqueueCommand(q, message(2));
    q = enqueueCommand(q, message(1));
    expect(q.current?.seq).toBe(1);
    expect(q.waiting.map((c) => c.seq)).toEqual([2]);
    q = advanceQueue(q, message(1));
    expect(q.current?.seq).toBe(2);
    q = advanceQueue(q, message(2));
    expect(q.current).toBeNull();
  });

  test("a sound that says twice it's over doesn't take the next one with it", () => {
    let q = [message(1), message(2), message(3)].reduce<PlayerQueue>((line, command) => enqueueCommand(line, command), EMPTY_PLAYER_QUEUE);
    q = advanceQueue(advanceQueue(q, message(1)), message(1));
    expect(q.current?.seq).toBe(2);
    expect(q.waiting.map((c) => c.seq)).toEqual([3]);
  });

  test("keeps at most the queue limit waiting", () => {
    let q: PlayerQueue = EMPTY_PLAYER_QUEUE;
    for (let i = 1; i <= WORKFLOW_PLAYER_LIMITS.queue + 5; i++) q = enqueueCommand(q, message(i));
    expect(q.waiting).toHaveLength(WORKFLOW_PLAYER_LIMITS.queue);
    expect(q.waiting[0]?.seq).toBe(2);
  });
});

test("a clip leaves as long before its end as the exit effect takes, a quarter of the clip at most", () => {
  expect(clipFadeOutMs(400, 30_000)).toBe(400);
  expect(clipFadeOutMs(0, 30_000)).toBe(0);
  expect(clipFadeOutMs(5000, 8000)).toBe(2000);
  // Not known yet.
  expect(clipFadeOutMs(400, NaN)).toBe(400);
});

test("clipEmbedUrl names the parent host and sound setting", () => {
  const url = new URL(clipEmbedUrl("AwkwardClip-abc_1", "overlay.example.test", true));
  expect(url.origin).toBe("https://clips.twitch.tv");
  expect(url.searchParams.get("clip")).toBe("AwkwardClip-abc_1");
  expect(url.searchParams.get("parent")).toBe("overlay.example.test");
  expect(url.searchParams.get("muted")).toBe("true");
});
