import { afterAll, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { ActiveIngestSignal } from "@repo/metrics";
import type { IngestNode as RegisteredIngestNode } from "@repo/supabase/queries/ingest/nodes";
import type { IngestNode } from "@/lib/nodes/ingest-nodes";

const signals = spyOn(await import("@repo/metrics"), "queryActiveIngestSignals");
const nodeSessions = await import("@repo/supabase/queries/ingest/node-sessions");
const sessions = spyOn(nodeSessions, "getNodesOfOpenIngestSessions");
const ended = spyOn(nodeSessions, "getEndedIngestSessionIds");
spyOn(console, "warn").mockImplementation(() => {});
const { readActiveSignals } = await import("@/lib/nodes/active-signals");
const { IngestNodeDetail } = await import("./ingest-node-detail");
const { IngestFleetOverview } = await import("./ingest-node-table");

afterAll(() => mock.restore());

const signal = (label: string): ActiveIngestSignal => ({
  streamKeyId: label,
  sessionId: `session-${label}`,
  label,
  protocol: "srt",
  userId: "4e440000-0000-4000-8000-000000000061",
  kbps: 4000,
  lastSeen: "2027-01-01T00:00:00Z",
});

const registered = {
  id: "node-1",
  name: "box-1",
  status: "linked",
  maintenance: false,
  hostname: "box-one",
  public_hostname: "box-1.example.test",
  cpu_cores: 8,
  ram_total_mb: 16_384,
  max_concurrent_sessions: null,
} as RegisteredIngestNode;

const now: IngestNode = {
  id: "node-1",
  name: "box-1",
  address: null,
  status: "linked",
  maintenance: false,
  createdAt: "2027-01-01T00:00:00Z",
  ready: true,
  health: "healthy",
  healthDetail: "HTTP 200",
  healthLatencyMs: 12,
  lastMetricAt: "2027-01-01T00:00:00Z",
  cpuPct: 42,
  ramUsedMb: 8192,
  ramTotalMb: 16_384,
  diskUsedPct: 30,
  loadAvg1: 1.5,
  rxBytesPerSec: 0,
  txBytesPerSec: 0,
};

async function page(initialNow: IngestNode | null = now) {
  return renderToStaticMarkup(<IngestNodeDetail node={registered} initialNow={initialNow} initialSignals={await readActiveSignals()} />);
}

beforeEach(() => {
  signals.mockResolvedValue([signal("here"), signal("elsewhere")]);
  sessions.mockResolvedValue(new Map([["session-here", "node-1"], ["session-elsewhere", "node-2"]]));
});

test("shows the node's hardware, its readings and only its own streams", async () => {
  const html = await page();
  for (const text of ["box-1.example.test", "box-one", "16 GB", "42.0%", "8 GB / 16 GB", ">here<"]) expect(html).toContain(text);
  expect(html).not.toContain(">elsewhere<");
  expect(html).not.toContain("tell on which node");
});

test("a stream that no open session places is counted, not left out silently", async () => {
  sessions.mockResolvedValue(new Map([["session-here", "node-1"]]));
  expect(await page()).toContain("1 more stream is live, but we couldn&#x27;t tell on which node.");

  sessions.mockRejectedValue(new Error("database down"));
  expect(await page()).toContain("2 more streams are live, but we couldn&#x27;t tell on which node.");
});

test("a stream that just stopped isn't live anymore, though its last samples are still there", async () => {
  const stopped = { ...signal("stopped"), sessionId: "4e440000-0000-4000-8000-000000000062" };
  signals.mockResolvedValue([signal("here"), stopped]);
  ended.mockResolvedValue(new Set([stopped.sessionId]));
  const html = await page();
  expect(html).toContain(">here<");
  expect(html).not.toContain("tell on which node");
  expect(ended.mock.lastCall![1]).toEqual([stopped.sessionId]);

  // Not known to have ended: it still counts.
  ended.mockResolvedValue(new Set());
  expect(await page()).toContain("1 more stream is live");
  ended.mockRejectedValue(new Error("database down"));
  expect(await page()).toContain("1 more stream is live");
});

test("a node without readings never reads as 0% CPU", async () => {
  const silent = await page({ ...now, cpuPct: null, ramUsedMb: null, ramTotalMb: null, diskUsedPct: null });
  expect(silent).toContain("No CPU, RAM or disk readings");
  expect(silent).not.toContain("0.0%");
  expect(await page(null)).toContain("Couldn&#x27;t load this node&#x27;s readings");
});

test("a row of the fleet list opens the page of the node", () => {
  const html = renderToStaticMarkup(
    <IngestFleetOverview initial={{ ingestNodes: [now], activeSignals: [] }} initialReporting={1} initialRegistered={1} facts={[]} />,
  );
  expect(html).toContain('href="/ingest/node-1"');
});
