"use client";

import { useEffect, useState } from "react";
import type { IngestStatsPayload } from "@repo/types/overlay-ws";
import { Badge, Card, CardContent, CardDescription, CardHeader, CardTitle } from "@repo/ui";
import { ingestProtocolName } from "@repo/schemas/ingest-protocol";
import { IngestDelay } from "@/components/irl/ingest-delay";
import { LiveStat } from "@/components/irl/live-stat";
import { connectStatusSocket } from "@/hooks/obs/status-socket";
import { userChannel } from "@/hooks/obs/user-channel";

// No update for this long means the stream has likely ended — every ingest
// server sends a sample once a second while a session is active.
const STALE_MS = 6_000;

type ConnStatus = "connecting" | "connected" | "disconnected";

function qualityBadge(stats: IngestStatsPayload): { label: string; variant: "default" | "outline" | "destructive" } {
  if (stats.protocol === "rtmp") return { label: "Live", variant: "default" };
  const loss = stats.pkt_recv_loss ?? 0;
  const rtt = stats.rtt_ms ?? 0;
  if (loss > 20 || rtt > 400) return { label: "Poor connection", variant: "destructive" };
  if (loss > 0 || rtt > 150) return { label: "Unstable", variant: "outline" };
  return { label: "Good", variant: "default" };
}

export function IngestLiveStats() {
  const [status, setStatus] = useState<ConnStatus>("connecting");
  const [stats, setStats] = useState<IngestStatsPayload | null>(null);

  useEffect(() => {
    let staleTimer: ReturnType<typeof setTimeout> | undefined;
    const stop = connectStatusSocket({
      ...userChannel("streamwizard.ingest_stats"),
      onConnected: (connected) => setStatus(connected ? "connected" : "disconnected"),
      onMessage: (data) => {
        try {
          const msg = JSON.parse(data) as { type: string; payload: IngestStatsPayload };
          if (msg.type !== "streamwizard.ingest_stats") return;
          setStats(msg.payload);
          clearTimeout(staleTimer);
          staleTimer = setTimeout(() => setStats(null), STALE_MS);
        } catch {
          // ignore malformed frames
        }
      },
    });
    return () => {
      stop();
      clearTimeout(staleTimer);
    };
  }, []);

  const badge = stats ? qualityBadge(stats) : null;

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          Incoming stream
          {badge && <Badge variant={badge.variant}>{badge.label}</Badge>}
        </CardTitle>
        <CardDescription>
          {status === "connecting" && "Connecting…"}
          {status === "disconnected" && "Connection lost. Reconnecting…"}
          {status === "connected" && !stats && "No stream coming in right now."}
          {status === "connected" && stats && `Receiving over ${ingestProtocolName(stats.protocol)}.`}
        </CardDescription>
      </CardHeader>
      {stats && <LiveStats stats={stats} />}
    </Card>
  );
}

/** The numbers of one sample. pkt_recv_loss counts since the previous one, a second earlier. */
export function LiveStats({ stats }: { stats: IngestStatsPayload }) {
  return (
    <CardContent className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
      <LiveStat label="Bitrate" value={stats.kbps != null ? `${Math.round(stats.kbps)} kbps` : "No data"} />
      {stats.protocol !== "rtmp" && (
        <>
          <LiveStat label="Round trip" value={stats.rtt_ms != null ? `${stats.rtt_ms.toFixed(0)} ms` : "No data"} />
          <LiveStat label="Lost packets" value={stats.pkt_recv_loss != null ? `${stats.pkt_recv_loss}/s` : "No data"} />
          <LiveStat
            label="Bandwidth estimate"
            value={stats.mbps_bandwidth != null ? `${stats.mbps_bandwidth.toFixed(1)} Mbps` : "No data"}
          />
        </>
      )}
      {/* Only a stream whose delay may grow by itself says where it started. */}
      {stats.latency_start_ms != null && stats.latency_ms != null && (
        <IngestDelay delayMs={stats.latency_ms} startMs={stats.latency_start_ms} />
      )}
    </CardContent>
  );
}
