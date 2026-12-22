import { describe, expect, it } from "bun:test";
import { readFileSync } from "fs";
import { join } from "path";
import { buildDemoEvent, buildDemoSwitcherStatus, DEMO_EVENT_DEFS } from "./demo-events";

// The auto switcher monitor's widget JS lives in a migration. This runs it,
// taken from that file, in a minimal fake DOM against the editor's demo
// statuses and the cases that once went wrong.

const sql = readFileSync(
  join(import.meta.dir, "../../../../supabase/migrations/20261222151000_auto_switcher_monitor_new_status.sql"),
  "utf8",
);
const js = sql.match(/\$js\$([\s\S]*?)\$js\$/)![1]!;

function element() {
  const classes = new Set<string>();
  return {
    textContent: "",
    style: {} as Record<string, string>,
    classes,
    classList: { toggle: (c: string, on: boolean) => (on ? classes.add(c) : classes.delete(c)) },
  };
}

// Our own file from the repo, run the way the overlay runtime runs it.
function widget(fieldData: Record<string, unknown> = {}) {
  const els: Record<string, ReturnType<typeof element>> = {};
  const document = { getElementById: (id: string) => (els[id] ??= element()) };
  let now = 1_000_000;
  const on: Record<string, (e: unknown) => void> = {};
  const window = { addEventListener: (n: string, f: (e: unknown) => void) => (on[n] = f) };
  const api = new Function("window", "document", "Date", "setInterval", `${js}\n;return { render };`)(
    window,
    document,
    { now: () => now, parse: Date.parse },
    () => 1,
  ) as { render: () => void };
  on.onWidgetLoad!({ detail: { fieldData } });
  return {
    send: (event: unknown) => on.onEventReceived!({ detail: { listener: "streamwizard.auto_switcher_status", event } }),
    wait: (ms: number) => ((now += ms), api.render()),
    shown: () => els.card!.classes.has("shown"),
    title: () => els.title!.textContent,
    note: () => (els.note!.style.display === "none" ? "" : els.note!.textContent),
  };
}

const status = (patch: Record<string, unknown>) => buildDemoSwitcherStatus(patch as never);

describe("auto switcher monitor widget", () => {
  const variants = Object.keys(DEMO_EVENT_DEFS["streamwizard.auto_switcher_status"].variants ?? {});
  for (const v of [undefined, ...variants]) {
    it(`renders the demo status ${v ?? "live"}`, () => {
      const w = widget();
      w.send(buildDemoEvent("streamwizard.auto_switcher_status", undefined, v).payload);
      expect(w.title().length).toBeGreaterThan(0);
      expect(w.title()).not.toContain("undefined");
    });
  }

  it("stays calm in a hold or pause without stats", () => {
    for (const s of [
      status({ state: "override", mode: "hold", latest: null, override: { scene_uuid: "a", scene_name: "BRB", expires_at: null } }),
      status({ state: "paused", mode: "paused", pause_reason: "unmanaged_scene" }),
    ]) {
      const w = widget();
      w.send(s);
      w.wait(16_000);
      expect(w.title()).not.toBe("No word from the switcher");
    }
  });

  it("counts down to the connection-lost scene between frames", () => {
    const w = widget();
    w.send(status({ progress: { toward: "offline", elapsed_ms: 1000, needed_ms: 20_000 } }));
    expect(w.note()).toBe("OBS switches scene in 19 s.");
    w.wait(16_000);
    expect(w.title()).toBe("No picture coming in");
    expect(w.note()).toBe("OBS switches scene in 3 s.");
  });

  it("says so when the switcher goes silent while stats should arrive", () => {
    const w = widget();
    w.send(status({}));
    w.wait(16_000);
    expect(w.title()).toBe("No word from the switcher");
  });

  it("survives odd statuses and treats scene names as text", () => {
    const w = widget();
    w.send({ state: "live", armed: true, streaks: { bitrate: { bad: 1, good: 0 } }, thresholds: { bitrate_trigger_polls: 4 } });
    expect(w.note()).toBe("OBS switches scene in 3 s.");
    w.send(status({ state: "override", mode: "hold", override: { scene_uuid: "a", scene_name: "BRB", expires_at: "soon" } }));
    expect(w.note()).toBe("The switcher waits until you release it.");
    w.send(status({ state: "paused", mode: "paused", pause_reason: "something_new" }));
    expect(w.title()).toBe("Paused");
    w.send(status({ state: "paused", mode: "paused", pause_reason: "unmanaged_scene", actual_scene: { uuid: "x", name: "<img src=x>", kind: "other" } }));
    expect(w.title()).toBe("Paused, you picked the scene <img src=x>");
    w.send(null);
    expect(w.shown()).toBe(false);
  });
});
