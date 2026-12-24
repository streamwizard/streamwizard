import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { IngestStatsPayload } from "@repo/types/overlay-ws";
import { LiveStats } from "./ingest-live-stats";

const render = (stats: IngestStatsPayload) => renderToStaticMarkup(<LiveStats stats={stats} />);

function values(stats: IngestStatsPayload): Record<string, string> {
  return Object.fromEntries([...render(stats).matchAll(/<p[^>]*>([^<]*)<\/p><p[^>]*>([^<]*)<\/p>/g)].map((match) => [match[1], match[2]]));
}

// Every ingest server sends one sample a second and counts from the previous one.
test("shows the packets lost in a sample as packets a second", () => {
  expect(values({ session_id: "s", protocol: "srtla", kbps: 6000.4, rtt_ms: 42.4, pkt_recv_loss: 3, mbps_bandwidth: 20 })).toEqual({
    Bitrate: "6000 kbps",
    "Round trip": "42 ms",
    "Lost packets": "3/s",
    "Bandwidth estimate": "20.0 Mbps",
  });
  expect(values({ session_id: "s", protocol: "swl", kbps: 4000, pkt_recv_loss: 0 })).toMatchObject({
    "Lost packets": "0/s",
    "Bandwidth estimate": "No data",
  });
});

test("RTMP only has a bitrate", () => {
  expect(values({ session_id: "s", protocol: "rtmp", kbps: 2500 })).toEqual({ Bitrate: "2500 kbps" });
});

test("a delay that has grown shows where it started, and can go back there", () => {
  const grown: IngestStatsPayload = { session_id: "s", protocol: "swl", latency_ms: 4500, latency_start_ms: 2000 };
  expect(values(grown).Delay).toBe("4.5 s (start 2.0 s)");
  const button = render(grown).match(/<button[^>]*>Reset delay<\/button>/)?.[0];
  expect(button).toContain('aria-label="Reset delay to 2.0 s"');
  expect(button).toContain('aria-disabled="false"');
});

test("a delay at its start has nothing to reset, and a fixed one isn't shown", () => {
  const atStart: IngestStatsPayload = { session_id: "s", protocol: "swl", latency_ms: 2000, latency_start_ms: 2000 };
  expect(values(atStart).Delay).toBe("2.0 s");
  // Off, but still a place for the keyboard: using the button is what turns it off.
  const button = render(atStart).match(/<button[^>]*>Reset delay/)?.[0];
  expect(button).toContain('aria-disabled="true"');
  expect(button).not.toContain(' disabled=""');
  expect(render({ session_id: "s", protocol: "srt", latency_ms: 2000 })).not.toContain("Delay");
});
