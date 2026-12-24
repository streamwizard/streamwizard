import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { IngestStatsPayload } from "@repo/types/overlay-ws";
import { LiveStats } from "./ingest-live-stats";

function values(stats: IngestStatsPayload): Record<string, string> {
  const html = renderToStaticMarkup(<LiveStats stats={stats} />);
  return Object.fromEntries([...html.matchAll(/<p[^>]*>([^<]*)<\/p><p[^>]*>([^<]*)<\/p>/g)].map((match) => [match[1], match[2]]));
}

// Every ingest server sends one sample a second and counts from the previous one.
test("shows the packets lost in a sample as packets a second", () => {
  expect(values({ session_id: "s", protocol: "srtla", kbps: 6000.4, rtt_ms: 42.4, pkt_recv_loss: 3, mbps_bandwidth: 20 })).toEqual({
    Bitrate: "6000 kbps",
    RTT: "42 ms",
    "Packet loss": "3/s",
    "Bandwidth est.": "20.0 Mbps",
  });
  expect(values({ session_id: "s", protocol: "swl", kbps: 4000, pkt_recv_loss: 0 })).toMatchObject({ "Packet loss": "0/s", "Bandwidth est.": "—" });
});

test("RTMP only has a bitrate", () => {
  expect(values({ session_id: "s", protocol: "rtmp", kbps: 2500 })).toEqual({ Bitrate: "2500 kbps" });
});
