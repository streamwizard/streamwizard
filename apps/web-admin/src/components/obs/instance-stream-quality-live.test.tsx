import { afterAll, afterEach, expect, mock, spyOn, test } from "bun:test";
import type { ObsOutputLatest } from "@repo/metrics";
import { SWRConfig } from "swr";
import { installDom } from "@/lib/test-dom";

const dom = await installDom();
let answer: () => Response;
spyOn(globalThis, "fetch").mockImplementation((async () => answer()) as unknown as typeof fetch);
const realSetTimeout = globalThis.setTimeout;
spyOn(globalThis, "setTimeout").mockImplementation(((run: () => void, ms = 0) => realSetTimeout(run, ms / 1000)) as typeof setTimeout);
const { InstanceStreamQualityLive } = await import("./instance-stream-quality-live");
const tiles = () =>
  dom.render(
    <SWRConfig value={{ provider: () => new Map() }}>
      <InstanceStreamQualityLive instanceId="instance-1" />
    </SWRConfig>,
  );
const down = () => Response.json({ error: "Couldn't read these metrics." }, { status: 503 });
const latest: ObsOutputLatest = {
  time: "2026-12-23T10:00:00Z",
  streamingActive: true,
  recordingActive: false,
  reconnecting: false,
  kbps: 6000,
  targetKbps: 6000,
  congestion: 0,
  dropPct: 0,
  encodeLagPct: 0,
  renderFps: 60,
  targetFps: 60,
  renderLagPct: 0,
};

afterEach(dom.unmount);
afterAll(async () => {
  mock.restore();
  await dom.restore();
});

test("a stream is only Live as long as its last reading is the newest", async () => {
  answer = () => Response.json({ latest });
  await tiles();
  await dom.until(() => dom.text().includes("Live"));
  answer = down;
  await dom.until(() => dom.text().includes("Not up to date"));
  expect(dom.text()).not.toContain("Live");
  expect(dom.text()).toContain("6.0 Mbps");
});

test("stats that couldn't be read never read as a closed OBS", async () => {
  answer = down;
  await tiles();
  await dom.until(() => dom.text().includes("Couldn't load the stream stats"));
  expect(dom.text()).not.toContain("OBS is closed");
});
