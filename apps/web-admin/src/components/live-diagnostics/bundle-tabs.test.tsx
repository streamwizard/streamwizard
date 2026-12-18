import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { buildSummary } from "@/lib/live-diagnostics/summary";
import { buildTimeline } from "@/lib/live-diagnostics/timeline";
import { BundleTabs } from "./bundle-tabs";
import { LogLines, viewText } from "./server-side-lists";
import { Timeline } from "./timeline";

// SWIRL-506: the bundle page's first render (the Summary tab) with sample
// data, as the server renders it: times in UTC until the browser takes over.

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
      <BundleTabs
        diagnosticsRef="SWD-7K3M-Q9XA"
        files={[]}
        server={null}
        summary={buildSummary({ events, feed: [], phone, appCrashes: 0 })}
        timeline={timeline}
        marks={null}
        unreadPhoneFiles={[]}
        userId="4f1b6a52-6a43-4b8e-9d0e-000000000001"
      />,
    );
    expect(html).toContain("1 switch skipped");
    expect(html).toContain("No app crashes");
    expect(html).toContain("Couldn&#x27;t load what the servers stored");
    expect(html).toContain("&lt;b&gt;closed&lt;/b&gt;");
    expect(html).toContain(`title="${SESSION}"`);
    expect(html).toContain(">dddddddd<");
    expect(html).toContain("18 Dec, 17:08:03");
    expect(html).toContain('title="2026-12-18 17:08:03 UTC"');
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
