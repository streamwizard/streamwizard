import { afterEach, beforeEach, describe, expect, jest, setSystemTime, spyOn, test } from "bun:test";
import { ClipRotation, type ClipPlayer, type ClipRotationView, type NextClipResult } from "./clip-rotation";

const settle = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};
async function advance(ms: number) {
  await settle();
  for (let left = ms; left > 0; left -= 500) {
    jest.advanceTimersByTime(Math.min(500, left));
    await settle();
  }
}

/** URLs that don't load. Like a real `<video>`: one error event on load, and play() rejects after that. */
let broken: Set<string>;

class FakePlayer {
  src = "";
  currentSrc = "";
  currentTime = 0;
  readyState = 0;
  networkState = 0;
  error: MediaError | null = null;
  playing = false;
  private listeners = new Map<string, Set<() => void>>();

  load() {
    this.error = null;
    this.readyState = 0;
    this.playing = false;
    queueMicrotask(() => {
      if (broken.has(this.src)) this.fail();
      else {
        this.readyState = 4;
        this.emit("canplay");
      }
    });
  }
  async play() {
    if (this.error) throw new DOMException("no source", "NotSupportedError");
    this.playing = true;
  }
  pause() {
    this.playing = false;
  }
  fail() {
    this.error = { code: 4, message: "" } as MediaError;
    this.emit("error");
  }
  addEventListener(type: string, listener: () => void) {
    this.listeners.set(type, (this.listeners.get(type) ?? new Set()).add(listener));
  }
  removeEventListener(type: string, listener: () => void) {
    this.listeners.get(type)?.delete(listener);
  }
  private emit(type: string) {
    for (const listener of [...(this.listeners.get(type) ?? [])]) listener();
  }
}

type Answer = NextClipResult<number>;
const clip = (id: string, cursor = 0): Answer => ({
  status: "clip",
  clip: { clipId: id, broadcasterId: "b", title: id, creatorName: "c", gameName: null, createdAtTwitch: "", viewCount: 1, durationSec: 5 },
  videoUrl: `${id}.mp4`,
  cursor,
});

let stop: (() => void) | undefined;

/** Runs a rotation over `answers`, one per request; past the end the last one repeats. */
function rotate(answers: (Answer | Error)[], settings = { random: false, crossfadeMs: 0 }, onAutoplayBlocked?: () => void) {
  const players = [0, 1, 2].map(() => new FakePlayer());
  const requests: { cursor: number | null; excluded: string[] }[] = [];
  const views: ClipRotationView[] = [];
  const rotation = new ClipRotation<number>({
    fetchNextClip: async (cursor, excluded) => {
      const answer = answers[Math.min(requests.length, answers.length - 1)]!;
      requests.push({ cursor, excluded });
      if (answer instanceof Error) throw answer;
      return answer;
    },
    player: (slot) => players[slot] as unknown as ClipPlayer,
    onView: (view) => views.push(view),
    settings: () => settings,
    onAutoplayBlocked,
  });
  stop = rotation.start();
  const view = () => views.at(-1);
  /** The clip on screen plays to its end. */
  const end = async () => {
    rotation.finished(view()!.activeSlot);
    await settle();
  };
  return { players, requests, rotation, view, end, showing: () => view()?.clip?.clipId };
}

beforeEach(() => {
  jest.useFakeTimers({ now: Date.parse("2026-10-08T12:00:00Z") });
  spyOn(Math, "random").mockReturnValue(1);
  spyOn(console, "warn").mockImplementation(() => {});
  broken = new Set();
});
afterEach(() => {
  stop?.();
  jest.useRealTimers();
  setSystemTime();
  jest.restoreAllMocks();
});

describe("ClipRotation", () => {
  test("plays one clip after another, the next one buffered ahead", async () => {
    const r = rotate([clip("a", 1), clip("b", 2), clip("c", 3), clip("d", 4)]);
    await settle();
    expect(r.showing()).toBe("a");
    expect(r.requests.map((q) => q.cursor)).toEqual([null, 1]);
    await r.end();
    expect([r.showing(), r.players[1]!.playing]).toEqual(["b", true]);
    await advance(500);
    expect(r.players[0]!.playing).toBe(false);
    await r.end();
    await r.end();
    expect(r.showing()).toBe("d");
  });

  test("a buffered clip that doesn't load is replaced by the next one", async () => {
    broken.add("b.mp4");
    const r = rotate([clip("a"), clip("b"), clip("c"), clip("d")]);
    await advance(2_000);
    await r.end();
    expect(r.showing()).toBe("c");
    expect(r.view()?.status).toBe("playing");
  });

  test("a buffered clip that breaks while it waits is replaced too", async () => {
    const r = rotate([clip("a"), clip("b"), clip("c"), clip("d")]);
    await settle();
    r.players[1]!.fail();
    await r.end();
    expect(r.showing()).toBe("c");
  });

  test("a clip that breaks on screen makes way for the next one", async () => {
    const r = rotate([clip("a"), clip("b"), clip("c")]);
    await settle();
    r.players[0]!.fail();
    await r.end();
    expect(r.showing()).toBe("b");
  });

  test("a clip that hangs on screen makes way for the next one", async () => {
    const r = rotate([clip("a"), clip("b"), clip("c")]);
    await advance(30_000);
    expect(r.showing()).toBe("a");
    await advance(10_000);
    expect(r.showing()).toBe("b");
  });

  test("a failed first request is tried again, with nothing on screen until it works", async () => {
    const r = rotate([new Error("offline"), { status: "failed", cursor: null }, clip("a")]);
    await settle();
    expect(r.view()).toMatchObject({ status: "waiting", clip: null });
    await advance(6_000);
    expect(r.showing()).toBe("a");
  });

  test("an empty set is reported and asked for again", async () => {
    const r = rotate([{ status: "empty" }, clip("a")]);
    await settle();
    expect(r.view()?.status).toBe("empty");
    await advance(2_000);
    expect(r.view()?.status).toBe("playing");
  });

  test("a failed request keeps the place the server moved on to", async () => {
    const r = rotate([{ status: "failed", cursor: 7 }, clip("a", 8)]);
    await advance(2_000);
    expect(r.requests.slice(0, 3).map((q) => q.cursor)).toEqual([null, 7, 8]);
  });

  test("a clip with no next one ready leaves the stream, and the rotation picks up again", async () => {
    const down = new Error("offline");
    const r = rotate([clip("a"), down, down, down, down, clip("b")]);
    await settle();
    await r.end();
    expect(r.showing()).toBe("a");
    await advance(2_500);
    expect(r.view()).toMatchObject({ status: "waiting", clip: null });
    await advance(30_000);
    expect(r.showing()).toBe("b");
  });

  test("waits longer between requests the longer nothing works", async () => {
    const r = rotate([new Error("offline")]);
    await advance(10 * 60_000);
    expect(r.requests.length).toBeLessThan(16);
  });

  test("a random draw excludes clips that just played, are playing or didn't load", async () => {
    broken.add("b.mp4");
    const r = rotate([clip("a"), clip("b"), clip("c"), clip("d")], { random: true, crossfadeMs: 0 });
    await advance(2_000);
    await r.end();
    expect(r.requests.at(-1)?.excluded.sort()).toEqual(["a", "b", "c"]);
  });

  test("the clip on screen is excluded from the next draw, for ten minutes after it ends", async () => {
    const r = rotate([clip("a"), clip("b"), clip("c")], { random: true, crossfadeMs: 0 });
    await settle();
    expect(r.requests[1]?.excluded).toEqual(["a"]);
    await advance(9_000);
    await r.end();
    // Ten minutes after "a" started, but not yet after it ended.
    setSystemTime(new Date("2026-10-08T12:10:05Z"));
    await r.end();
    expect(r.requests.at(-1)?.excluded).toContain("a");
  });

  test("the clip on screen is the last one a random draw may come back to", async () => {
    broken.add("c.mp4");
    const r = rotate([clip("a"), clip("b"), clip("a"), clip("c"), clip("b")], { random: true, crossfadeMs: 0 });
    await settle();
    await r.end();
    expect(r.requests[2]?.excluded).toEqual(["a", "b"]);
    await r.end();
    expect(r.requests[3]?.excluded).toEqual(["b", "a"]);
    // "c" doesn't load. It is newer than "a", but "a" is what the viewers see.
    await advance(2_000);
    expect(r.requests[4]?.excluded).toEqual(["b", "c", "a"]);
  });

  test("stops for good", async () => {
    const r = rotate([new Error("offline")]);
    await settle();
    stop?.();
    await advance(60_000);
    expect(r.requests).toHaveLength(1);
  });
});

describe("held by the editor", () => {
  test("a paused clip stops, stays past its length and goes on when let go", async () => {
    const { players, rotation, showing, end } = rotate([clip("a"), clip("b"), clip("c")]);
    await settle();
    rotation.setPaused(true);
    expect(players[0]!.playing).toBe(false);
    await advance(120_000);
    expect(showing()).toBe("a");

    rotation.setPaused(false);
    expect(players[0]!.playing).toBe(true);
    await end();
    expect(showing()).toBe("b");
  });

  test("a rotation that starts paused shows its first clip without playing it", async () => {
    const { players, rotation, showing } = rotate([clip("a")]);
    rotation.setPaused(true);
    await settle();
    expect(showing()).toBe("a");
    expect(players.some((p) => p.playing)).toBe(false);
  });

  test("says when the browser blocks playing, and tries again when asked", async () => {
    const blocked = { times: 0 };
    const play = spyOn(FakePlayer.prototype, "play").mockRejectedValue(new DOMException("no click yet", "NotAllowedError"));
    const { players, rotation } = rotate([clip("a")], undefined, () => blocked.times++);
    await settle();
    expect(blocked.times).toBe(1);

    play.mockRestore();
    rotation.setPaused(false);
    expect(players[0]!.playing).toBe(true);
  });
});
