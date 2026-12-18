import { beforeEach, describe, expect, mock, test } from "bun:test";
import type { AutoSwitcherDecision } from "@repo/metrics";
import type { AutoSwitcherConfigRow } from "@repo/supabase/queries/irl/auto-switcher";

mock.module("@repo/supabase", () => ({ supabase: {} }));
let decisions: AutoSwitcherDecision[] = [];
const realMetrics = await import("@repo/metrics");
mock.module("@repo/metrics", () => ({ ...realMetrics, trackAutoSwitcherDecision: (d: AutoSwitcherDecision) => decisions.push(d) }));

const { recordTransition, resetTransitions } = await import("./transitions");
type Deps = NonNullable<Parameters<typeof recordTransition>[2]>;
type T = Parameters<typeof recordTransition>[1];

const USER = "4f1b6a52-6a43-4b8e-9d0e-000000000001";

const row = (over: Partial<AutoSwitcherConfigRow> = {}) =>
  ({
    user_id: USER,
    enabled: true,
    log_events_enabled: true,
    chat_notices_enabled: true,
    chat_template_degraded: "low {bitrate} kbps {loss}%",
    chat_template_offline: "gone",
    chat_template_recovered: "back",
    ...over,
  }) as AutoSwitcherConfigRow;

const transition = (over: Partial<T> = {}): T => ({
  transition_id: "6b0f0e7e-1f53-4c8f-a2f4-5d4e2b9c0a11",
  at: 1_765_000_000_000,
  from_scene: "Live",
  to_scene: "Low",
  reason: "auto_fallback",
  detail: "bitrate 300 < 450",
  session_id: "s1",
  label: "Cam A",
  chat_notice: "degraded",
  metrics: { kbps: 300.4, rtt_ms: 80, loss_pct: 4, drop_pct: 1.25, protocol: "srt" },
  ...over,
});

let reads = 0;
let logged: unknown[][] = [];
let chats: unknown[][] = [];
let config: AutoSwitcherConfigRow | null = row();
let failRead = false;
let releaseRead: (() => void) | null = null;

const deps: Deps = {
  readConfigRow: async () => {
    reads++;
    if (releaseRead) await new Promise<void>((r) => (releaseRead = r));
    if (failRead) throw new Error("supabase down");
    return config;
  },
  logSwitchEvent: async (...args) => {
    logged.push(args);
  },
  sendChatNotice: async (...args) => {
    chats.push(args);
  },
};

beforeEach(() => {
  resetTransitions();
  decisions = [];
  reads = 0;
  logged = [];
  chats = [];
  config = row();
  failRead = false;
  releaseRead = null;
});

describe("recordTransition", () => {
  test("logs the event and sends the notice the switcher asked for, with the judged drop", async () => {
    expect(await recordTransition(USER, transition(), deps)).toEqual({ duplicate: false });
    expect(logged).toHaveLength(1);
    expect(logged[0]![1]).toMatchObject({ to_scene: "Low", reason: "auto_fallback", label: "Cam A" });
    expect(chats).toEqual([[USER, "degraded", "low {bitrate} kbps {loss}%", { bitrate: 300.4, rtt: 80, loss: 1.25, scene: "Low" }]]);
  });

  test("a retry with the same id does nothing again", async () => {
    await recordTransition(USER, transition(), deps);
    expect(await recordTransition(USER, transition(), deps)).toEqual({ duplicate: true });
    expect([reads, logged.length, chats.length]).toEqual([1, 1, 1]);
  });

  test("two requests at the same time do the work once", async () => {
    releaseRead = () => {};
    const first = recordTransition(USER, transition(), deps);
    const second = recordTransition(USER, transition(), deps);
    await Promise.resolve();
    releaseRead!();
    expect(await Promise.all([first, second])).toEqual([{ duplicate: false }, { duplicate: true }]);
    expect([reads, logged.length, chats.length]).toEqual([1, 1, 1]);
  });

  test("ids are per user", async () => {
    await recordTransition(USER, transition(), deps);
    await recordTransition("4f1b6a52-6a43-4b8e-9d0e-000000000002", transition(), deps);
    expect(logged).toHaveLength(2);
  });

  test("a failed run is forgotten, so the retry does the work", async () => {
    failRead = true;
    await expect(recordTransition(USER, transition(), deps)).rejects.toThrow("supabase down");
    failRead = false;
    expect(await recordTransition(USER, transition(), deps)).toEqual({ duplicate: false });
    expect(logged).toHaveLength(1);
  });

  test("a duplicate waiting on a run that fails fails too, so the switcher retries", async () => {
    releaseRead = () => {};
    failRead = true;
    const first = recordTransition(USER, transition(), deps);
    const second = recordTransition(USER, transition(), deps);
    await Promise.resolve();
    releaseRead!();
    const settled = await Promise.allSettled([first, second]);
    expect(settled.map((s) => s.status)).toEqual(["rejected", "rejected"]);
  });

  test("the user's own settings gate the event log and chat", async () => {
    config = row({ log_events_enabled: false, chat_notices_enabled: false });
    await recordTransition(USER, transition(), deps);
    expect([logged.length, chats.length]).toEqual([0, 0]);

    config = row();
    await recordTransition(USER, transition({ transition_id: "6b0f0e7e-1f53-4c8f-a2f4-5d4e2b9c0a12", chat_notice: null }), deps);
    expect([logged.length, chats.length]).toEqual([1, 0]);
  });

  test("a user without a config row gets nothing", async () => {
    config = null;
    expect(await recordTransition(USER, transition(), deps)).toEqual({ duplicate: false });
    expect([logged.length, chats.length]).toEqual([0, 0]);
  });

  test("missing metrics render as unknown, not as zero", async () => {
    await recordTransition(USER, transition({ transition_id: "6b0f0e7e-1f53-4c8f-a2f4-5d4e2b9c0a13", chat_notice: "offline", metrics: null }), deps);
    expect(chats[0]).toEqual([USER, "offline", "gone", { bitrate: undefined, rtt: undefined, loss: undefined, scene: "Low" }]);
  });

  test("a late retry of an older switch is logged, but its chat notice is skipped", async () => {
    const degraded = transition({ transition_id: "6b0f0e7e-1f53-4c8f-a2f4-5d4e2b9c0a21", chat_notice: "degraded", at: 1_000 });
    const recovered = transition({ transition_id: "6b0f0e7e-1f53-4c8f-a2f4-5d4e2b9c0a22", chat_notice: "recovered", at: 2_000 });
    failRead = true;
    await expect(recordTransition(USER, degraded, deps)).rejects.toThrow();
    failRead = false;
    await recordTransition(USER, recovered, deps);
    await recordTransition(USER, degraded, deps);
    expect(chats.map((c) => c[1])).toEqual(["recovered"]);
    expect(logged.map((l) => (l[1] as { to_scene: string; at: number }).at)).toEqual([2_000, 1_000]);
  });

  test("a retry of the newest switch still sends its notice", async () => {
    await recordTransition(USER, transition({ transition_id: "6b0f0e7e-1f53-4c8f-a2f4-5d4e2b9c0a31", at: 1_000 }), deps);
    const newest = transition({ transition_id: "6b0f0e7e-1f53-4c8f-a2f4-5d4e2b9c0a32", chat_notice: "offline", at: 3_000 });
    failRead = true;
    await expect(recordTransition(USER, newest, deps)).rejects.toThrow();
    failRead = false;
    await recordTransition(USER, newest, deps);
    // Same time as the newest counts as newest.
    await recordTransition(USER, transition({ transition_id: "6b0f0e7e-1f53-4c8f-a2f4-5d4e2b9c0a33", chat_notice: "recovered", at: 3_000 }), deps);
    expect(chats.map((c) => c[1])).toEqual(["degraded", "offline", "recovered"]);
  });

  test("every switch is a decision point for staff, event log off or not, once per id; detail redacted", async () => {
    config = row({ log_events_enabled: false, chat_notices_enabled: false });
    const t = transition({ detail: "obs said Bearer abc.def at 10.0.0.7" });
    await recordTransition(USER, t, deps);
    await recordTransition(USER, t, deps);
    expect(decisions).toEqual([
      {
        userId: USER,
        at: t.at,
        outcome: "switched",
        reason: "auto_fallback",
        fromScene: "Live",
        toScene: "Low",
        detail: "obs said <redacted> at <ip>",
        sessionId: "s1",
      },
    ]);
  });

  test("a failed config read writes no decision (the retry will)", async () => {
    failRead = true;
    await expect(recordTransition(USER, transition(), deps)).rejects.toThrow();
    expect(decisions).toEqual([]);
  });
});
