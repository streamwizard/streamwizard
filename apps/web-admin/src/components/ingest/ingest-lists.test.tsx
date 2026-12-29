import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { LocatedIngestSignal } from "@/lib/nodes/active-signals";
import { ActiveSignalsTable } from "./active-signals-table";
import { IngestFleetOverview, type IngestNodeFacts } from "./ingest-node-table";

const node = (id: string, version?: string | null): IngestNodeFacts => ({
  id,
  name: id,
  status: "linked",
  maintenance: false,
  tailscale_ip: null,
  public_hostname: `${id}.example.test`,
  public_ip: null,
  ingest_version: version,
});

/** The cell of every node under this heading of the table. */
function column(html: string, heading: string): string[] {
  const text = (cell: string) => cell.replace(/<[^>]*>/g, "");
  const heads = [...html.matchAll(/<th[^>]*>([^]*?)<\/th>/g)].map((match) => text(match[1]!));
  const body = html.slice(html.indexOf("<tbody"), html.indexOf("</tbody>"));
  return [...body.matchAll(/<tr[^>]*>([^]*?)<\/tr>/g)].map(
    (row) => [...row[1]!.matchAll(/<td[^>]*>([^]*?)<\/td>/g)].map((cell) => text(cell[1]!))[heads.indexOf(heading)] ?? "no such column",
  );
}

test("the node list shows which version each node runs, blank when it doesn't say", () => {
  const html = renderToStaticMarkup(
    <IngestFleetOverview
      initial={{ ingestNodes: [], activeSignals: [] }}
      initialReporting={2}
      initialRegistered={3}
      facts={[node("one", "1.4.0"), node("two", null), node("three")]}
    />,
  );
  expect(column(html, "Ingest version")).toEqual(["1.4.0", "—", "—"]);
});

test("the stream list names our own protocol, not its short code", () => {
  const signal = (protocol: string): LocatedIngestSignal => ({
    streamKeyId: protocol,
    sessionId: protocol,
    label: protocol,
    protocol,
    userId: "4e440000-0000-4000-8000-000000000061",
    kbps: 4000,
    lastSeen: "2027-01-01T00:00:00Z",
    nodeId: null,
  });
  const html = renderToStaticMarkup(<ActiveSignalsTable initialData={[signal("swl"), signal("srtla")]} nodeNames={{}} />);
  expect(column(html, "Protocol")).toEqual(["StreamWizard Live", "SRTLA"]);
});
