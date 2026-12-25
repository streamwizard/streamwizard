import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { buildSummary } from "@/lib/live-diagnostics/summary";
import { buildTimeline } from "@/lib/live-diagnostics/timeline";
import { BundleHeader } from "./bundle-details";
import { BundleSummary, BundleTabs } from "./bundle-tabs";
import { DiagnosticsTable } from "./diagnostics-view";
import { LogLines, SessionList, viewText } from "./server-side-lists";
import { Timeline, TimelineRow } from "./timeline";

// The bundle page's first render (the Summary tab) with sample data, as the
// server renders it.

const T = Date.UTC(2026, 11, 18, 17, 8, 3);
const SESSION = "dddddddd-0000-4000-8000-000000000004";
const events = [
  { timeMs: T, kind: "switch" as const, title: "Switch skipped: Live to BRB", detail: "low_bitrate", problem: true, tag: "switch:skipped", sessionId: SESSION },
];
const phone = [{ timeMs: T + 1000, text: "sender error: <b>closed</b>", problem: true }];
const timeline = buildTimeline(events, phone);

describe("bundle tabs", () => {
  test("summary tab: counts in words, newest problems, short ids", () => {
    const html = renderToStaticMarkup(
      <BundleSummary
        server={null}
        summary={buildSummary({ server: { tagCounts: { "switch:skipped": 1 }, feed: [] }, phone, appCrashes: 0, unread: [] })}
        timeline={timeline}
        unreadPhoneFiles={["event log"]}
        notSent={["exit reasons"]}
      />,
    );
    expect(html).toContain("1 switch skipped");
    expect(html).toContain("No app crashes during this time");
    expect(html).toContain("Couldn&#x27;t load what the servers stored");
    expect(html).toContain("Couldn&#x27;t read the phone&#x27;s event log");
    expect(html).toContain("Not in this bundle: the phone&#x27;s exit reasons");
    expect(html).toContain("&lt;b&gt;closed&lt;/b&gt;");
    expect(html).toContain(`title="${SESSION}"`);
    expect(html).toContain(">dddddddd<");
    expect(html).toContain('dateTime="2026-12-18T17:08:04.000Z"');
  });

  test("\"No problems found\" only when everything was read", () => {
    const server = { range: { fromMs: T, toMs: T + 60_000, capped: false, clamped: false }, sessions: [], ingest: [], obsOutput: [], failedEventSources: [] };
    const summary = (props: Partial<React.ComponentProps<typeof BundleSummary>>) =>
      renderToStaticMarkup(<BundleSummary server={server} summary={[]} timeline={[]} unreadPhoneFiles={[]} notSent={[]} {...props} />);
    expect(summary({})).toContain("No problems found.");
    const partly = [{ server: null }, { server: { ...server, failedEventSources: ["Feed state"] } }, { unreadPhoneFiles: ["event log"] }, { notSent: ["event log"] }];
    for (const props of partly) {
      expect(summary(props)).not.toContain("No problems found.");
      expect(summary(props)).toContain("No problems in what could be read.");
    }
  });

  test("a long word in what a user typed wraps instead of running off a phone's screen", () => {
    const link = "https://clips.example.com/AwkwardHelplessSalamanderSwiftRage-abcdefghijklmnop";
    const iso = new Date(T).toISOString();
    const row = {
      id: "1", ref: "SWD-7K3M-Q9XA", user_id: "u", user: { name: "streamer", email: null }, created_at: iso, expires_at: iso,
      app_version: "0.41.0-nightly", device: "Pixel", android: "15", note: link, includes_location: false, files: [], size_bytes: 1,
    };
    const around = (html: string, text: string) => html.slice(0, html.indexOf(text)).match(/class="[^"]*"/g)?.at(-1);
    // The user, the phone and the note share a grid column.
    const fields = renderToStaticMarkup(<BundleHeader row={row} />).match(/<dd [^>]*>/g) ?? [];
    expect(fields.length).toBeGreaterThan(0);
    for (const field of fields) expect(field).toContain("wrap-anywhere");
    expect(around(renderToStaticMarkup(<TimelineRow item={{ ...timeline[0]!, title: link }} />), link)).toContain("wrap-anywhere");
    const session = { id: SESSION, keyLabel: link, nodeId: "n", createdAt: iso, endedAt: null, endKind: null, latencyMs: null };
    expect(around(renderToStaticMarkup(<SessionList sessions={[session]} />), link)).toContain("wrap-anywhere");
    // The table keeps a version on one line, the phone list doesn't.
    expect(renderToStaticMarkup(<DiagnosticsTable rows={[row]} />)).not.toMatch(/class="[^"]*(?<!:)whitespace-nowrap[^"]*">0\.41\.0-nightly/);
  });

  test("a phone file with only an end time says until when", () => {
    const row = (from_ms: number | null, to_ms: number | null) => {
      const files = [{ name: "location.txt.gz", kind: "location", size_bytes: 2048, from_ms, to_ms }];
      return renderToStaticMarkup(<BundleTabs diagnosticsRef="SWD-7K3M-Q9XA" files={files} userId="u" summary={null} timeline={null} charts={null} />);
    };
    expect(row(null, T)).toMatch(/until <time dateTime="2026-12-18T17:08:03.000Z"/);
    expect(row(T, T)).toMatch(/<\/time> to <time/);
    expect(row(null, null)).toContain("no time range");
  });

  test("the tabs render the phone files straight away, with the slots as given", () => {
    const html = renderToStaticMarkup(
      <BundleTabs
        diagnosticsRef="SWD-7K3M-Q9XA"
        files={[{ name: "event-log.txt.gz", kind: "event-log", size_bytes: 2048, from_ms: T, to_ms: T + 60_000 }]}
        userId="4f1b6a52-6a43-4b8e-9d0e-000000000001"
        summary={<p>summary slot</p>}
        timeline={<p>timeline slot</p>}
        charts={<p>charts slot</p>}
      />,
    );
    expect(html).toContain("summary slot");
    // Kept mounted (hidden) so their state survives a tab switch.
    expect(html).toContain("timeline slot");
    expect(html).toContain("event-log.txt.gz");
    expect(html).not.toContain("charts slot");
    expect(html).toContain("Loading the server logs");
  });

  test("timeline starts on Problems, with a pressed chip and counts", () => {
    const html = renderToStaticMarkup(<Timeline items={[...timeline, { ...timeline[0]!, problem: false, timeMs: T + 5 }]} />);
    expect(html).toMatch(/aria-pressed="true"[^>]*>.*Problems/);
    expect(html).toContain("2 of 3 events");
  });
});

describe("server logs", () => {
  const USER = "4f1b6a52-6a43-4b8e-9d0e-000000000001";
  const lines = [
    { timeMs: T, service: "ingest", line: `2026-12-18T17:08:03.002113Z  INFO user=${USER} up` },
    { timeMs: T, service: "rest-api", line: JSON.stringify({ level: "info", message: "renew", userId: USER, other: `${USER}x` }) },
    { timeMs: T, service: "ingest", line: "down" },
  ];

  test("the bundle's user is 'this user' (exact id only), no repeated ISO time", () => {
    const text = viewText(lines, USER);
    expect(text).toContain("ingest INFO user=this user up");
    expect(text).toContain("rest-api INFO renew userId=this user other=this userx");
    expect(text).not.toContain("2026-12-18T17:08");
  });

  test("a chip per service with its count, none pressed at first", () => {
    const html = renderToStaticMarkup(<LogLines diagnosticsRef="SWD-7K3M-Q9XA" lines={lines} userId={USER} />);
    expect(html).toMatch(/aria-pressed="false"[^>]*>ingest<span[^>]*>2</);
    expect(html).toMatch(/aria-pressed="false"[^>]*>rest-api<span[^>]*>1</);
  });
});
