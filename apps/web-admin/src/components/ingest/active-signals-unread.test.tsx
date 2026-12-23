import { afterAll, expect, mock, spyOn, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { ActiveIngestSignal } from "@repo/metrics";

const query = spyOn(await import("@repo/metrics"), "queryActiveIngestSignals");
spyOn(console, "warn").mockImplementation(() => {});
const { ActiveSignalsTable } = await import("./active-signals-table");
const { IngestFleetOverview } = await import("./ingest-node-table");
const { readActiveSignals } = await import("@/lib/nodes/active-signals");

afterAll(() => mock.restore());

const fleet = (activeSignals: ActiveIngestSignal[] | null) =>
  renderToStaticMarkup(<IngestFleetOverview initial={{ ingestNodes: [], activeSignals }} initialReporting={1} initialRegistered={1} facts={[]} />);
const streams = (activeSignals: ActiveIngestSignal[] | null) =>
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
