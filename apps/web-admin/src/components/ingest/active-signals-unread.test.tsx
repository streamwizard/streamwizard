import { afterAll, expect, mock, spyOn, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { LocatedIngestSignal } from "@/lib/nodes/active-signals";

const query = spyOn(await import("@repo/metrics"), "queryActiveIngestSignals");
spyOn(console, "warn").mockImplementation(() => {});
const { ActiveSignalsTable } = await import("./active-signals-table");
const { IngestFleetOverview } = await import("./ingest-node-table");
const { readActiveSignals } = await import("@/lib/nodes/active-signals");

afterAll(() => mock.restore());

const fleet = (activeSignals: LocatedIngestSignal[] | null) =>
  renderToStaticMarkup(<IngestFleetOverview initial={{ ingestNodes: [], activeSignals }} initialReporting={1} initialRegistered={1} facts={[]} />);
const nodes = (reporting: number | null, registered: number | null) =>
  renderToStaticMarkup(
    <IngestFleetOverview initial={{ ingestNodes: [], activeSignals: [] }} initialReporting={reporting} initialRegistered={registered} facts={[]} />,
  );
const streams = (activeSignals: LocatedIngestSignal[] | null) =>
  renderToStaticMarkup(<ActiveSignalsTable initialData={activeSignals} nodeNames={{}} />);

test("nobody live reads as zero", async () => {
  query.mockResolvedValue([]);
  const signals = await readActiveSignals();
  expect(fleet(signals)).toContain(">0<");
  expect(streams(signals)).toContain("No active streams");
});

test("signals that couldn't be read never read as nobody live", async () => {
  query.mockRejectedValue(new Error("influx down"));
  const signals = await readActiveSignals();
  expect(fleet(signals)).not.toContain(">0<");
  expect(fleet(signals)).not.toContain("0 kbps");
  expect(fleet(signals)).toContain("Couldn&#x27;t load");
  expect(streams(signals)).not.toContain("No active streams");
  expect(streams(signals)).toContain("Couldn&#x27;t load the streams");
});

test("nodes that couldn't be read never read as nodes that are silent, or as none", () => {
  expect(nodes(0, 2)).toContain(">0 / 2<");
  expect(nodes(null, 2)).not.toContain(">0 / 2<");
  expect(nodes(null, 2)).toContain("Couldn&#x27;t load<");
  expect(nodes(0, 0)).toContain("No nodes registered");
  expect(nodes(null, null)).not.toContain("No nodes registered");
});
