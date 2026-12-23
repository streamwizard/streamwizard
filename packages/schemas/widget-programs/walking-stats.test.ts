import { describe, expect, setSystemTime, afterEach, test } from "bun:test";
import { readProgram } from "../scripts/widget-programs";

// Runs the walking stats program in a minimal fake page: enough elements to
// write to, a channel state it can read and write, and GPS fixes on demand.

const program = readProgram("walking-stats");
const START = Date.UTC(2027, 0, 1, 12);
/** Degrees of latitude per metre, on the sphere the widget measures with. */
const METRE = 180 / (Math.PI * 6371000);

function element() {
  const classes = new Set<string>();
  return {
    textContent: "",
    parentElement: null,
    remove() {},
    style: { setProperty() {} },
    classList: {
      add: (name: string) => classes.add(name),
      toggle: (name: string, on: boolean) => (on ? classes.add(name) : classes.delete(name)),
    },
  };
}

async function widget(saved: Record<string, unknown> = {}, fieldData: Record<string, unknown> = {}) {
  const elements: Record<string, ReturnType<typeof element>> = {};
  const listeners: Record<string, (event: unknown) => void> = {};
  const writes: { key: string; value: unknown }[] = [];
  let now = START;
  let north = 0;
  setSystemTime(now);

  const userState = {
    getAll: async () => saved,
    set: async (key: string, value: unknown) => void writes.push({ key, value }),
  };
  const document = {
    getElementById: (id: string) => (elements[id] ??= element()),
    createElement: element,
    documentElement: element(),
    head: { appendChild() {} },
    visibilityState: "visible",
  };
  const StreamWizard = { userState };
  const page: Record<string, unknown> = {
    window: { StreamWizard },
    StreamWizard,
    document,
    addEventListener: (name: string, listener: (event: unknown) => void) => (listeners[name] = listener),
    gsap: { to() {}, from() {}, fromTo() {} },
    setInterval: () => 0,
    setTimeout: () => 0,
    fetch: () => new Promise(() => {}),
    navigator: { language: "en" },
    console: { info() {}, warn() {} },
  };
  // Our own file from the repo, run the way the overlay runtime runs it.
  new Function(...Object.keys(page), program)(...Object.values(page));
  listeners.onWidgetLoad!({ detail: { fieldData } });
  await Bun.sleep(0);

  const receive = (listener: string, event: unknown) => listeners.onEventReceived!({ detail: { listener, event } });
  return {
    /** Walks north at a steady pace, one GPS fix a second. */
    walk(seconds: number, metresPerSecond: number) {
      for (let second = 0; second < seconds; second++) {
        now += 1000;
        north += metresPerSecond;
        setSystemTime(now);
        receive("streamwizard.geo", {
          latitude: 52 + north * METRE,
          longitude: 5,
          speed: metresPerSecond,
          accuracy: 5,
          timestamp: now,
        });
      }
    },
    state: (key: string, value: unknown) => receive("streamwizard.user_state", { key, value }),
    distance: () => `${elements.distanceValue!.textContent} ${elements.distanceUnit!.textContent}`,
    /** The last distance the widget saved. */
    savedDistance: async () => {
      await Bun.sleep(0);
      return writes.filter((write) => write.key === "distance").at(-1)?.value;
    },
  };
}

afterEach(() => {
  setSystemTime();
});

describe("walking stats widget", () => {
  test("counts what was walked, and saves it with the stream it belongs to", async () => {
    const w = await widget({ "sys.stream_id": "stream-1" });
    expect(w.distance()).toBe("0 m");
    w.walk(201, 1.5);
    // 200 steps of 1.5 m, since the first fix is only where the walk starts.
    // The widget corrects itself while it goes, so allow it a percent.
    expect(Math.abs(Number.parseInt(w.distance(), 10) - 300)).toBeLessThanOrEqual(3);
    expect(await w.savedDistance()).toMatchObject({ m: expect.any(Number), streamId: "stream-1" });
  });

  test("a phone that lies still doesn't count", async () => {
    const w = await widget();
    w.walk(120, 0);
    expect(w.distance()).toBe("0 m");
  });

  test("goes on from the saved distance after a reload", async () => {
    const w = await widget({ distance: { m: 4200, streamId: "stream-1" }, "sys.stream_id": "stream-1" });
    expect(w.distance()).toBe("4.20 km");
  });

  test("starts at 0 when the server resets the distance for a new stream", async () => {
    const w = await widget({ distance: { m: 4200, streamId: "stream-1" }, "sys.stream_id": "stream-1" });
    w.state("sys.stream_id", "stream-2");
    w.state("distance", { m: 0 });
    expect(w.distance()).toBe("0 m");
    expect(await w.savedDistance()).toMatchObject({ m: 0, streamId: "stream-2" });
  });

  test("keeps counting over streams when the streamer chose that", async () => {
    const w = await widget({ distance: { m: 4200 } }, { distanceReset: "keep" });
    w.state("distance", { m: 0 });
    expect(w.distance()).toBe("4.20 km");
  });

  test("starts at 0 on every load when the streamer chose that", async () => {
    const w = await widget({ distance: { m: 4200 } }, { distanceReset: "load" });
    expect(w.distance()).toBe("0 m");
  });

  test("the editor's demo motion is never saved", async () => {
    const w = await widget({}, { demoMode: true });
    w.walk(60, 1.5);
    expect(await w.savedDistance()).toBeUndefined();
  });
});
