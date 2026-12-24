import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { ObsInstanceSnapshot, ObsNodeSnapshot } from "@repo/metrics";
import { ObsFleetOverview, type ObsNodeFacts } from "./obs-node-table";

const facts = [{ id: "4d9f3f0e-5f5c-4d0b-9f0e-0f6f3c1d2a10", name: "box-1", status: "linked", max_instances: 4 }] as ObsNodeFacts[];
const reading = { nodeId: "box-1", runningInstanceCount: 0, maxInstances: 4, vramUsedMb: 0, vramTotalMb: 16384, cpuPct: 1, gpuUtilPct: 0, ramUsedMb: 1, ramTotalMb: 2, encoderUtilPct: 0, nvencSessions: 0, nvencAvgFps: 0, powerDrawW: 30, rxBytesPerSec: 0, txBytesPerSec: 0 } as ObsNodeSnapshot;

function show(nodeSnapshot: ObsNodeSnapshot[] | null, instanceSnapshot: ObsInstanceSnapshot[] | null, known = facts) {
  const initial = { fleet: [], nodeSnapshot, instanceSnapshot, incomplete: !nodeSnapshot || !instanceSnapshot };
  return renderToStaticMarkup(<ObsFleetOverview initial={initial} facts={known} />).replaceAll("&#x27;", "'");
}

test("a node with nothing running reads as zero", () => {
  const page = show([reading], []);
  expect(page).toContain(">0 / 4<");
  expect(page).toContain("No instances running");
  expect(page).not.toContain("Couldn't load");
});

test("readings that couldn't be loaded never read as zero", () => {
  const page = show(null, null);
  expect(page).not.toContain(">0 / ");
  expect(page).not.toContain("0.0 GB");
  expect(page.match(/Couldn't load</g)).toHaveLength(4);
  expect(page).toContain("Couldn't load the instances");
  expect(page).not.toContain("No instances running");
  // The node itself comes from the registry, so its row stays.
  expect(page).toContain("box-1");
});

test("a fleet that sends no readings has no total of zero", () => {
  const page = show([], []);
  expect(page).toContain(">0 / 1<");
  expect(page).not.toContain(">0 / 0<");
  expect(page).toContain("No nodes reporting");
});

test("a list that couldn't be loaded isn't an empty one", () => {
  expect(show(null, null, [])).not.toContain("No nodes registered");
  expect(show([], [], [])).toContain("No nodes registered");
});
