"use client";

import { useEffect, useRef, useState } from "react";
import type { IngestStatsPayload } from "@repo/types/overlay-ws";
import { supabase } from "@repo/supabase/next/client";
import { Badge, Button, Card, CardContent, CardDescription, CardHeader, CardTitle } from "@repo/ui";
import { toast } from "sonner";
import { resetIngestDelay } from "@/actions/irl/reset-delay";
import { env } from "@/lib/env";
import { useSession } from "@/providers/session-provider";

// No update for this long means the stream has likely ended — the media plane
// reports every second while a session is active.
const STALE_MS = 6_000;

type ConnStatus = "connecting" | "connected" | "disconnected";

function qualityBadge(stats: IngestStatsPayload): { label: string; variant: "default" | "secondary" | "destructive" } {
  if (stats.protocol === "rtmp") return { label: "live", variant: "default" };
  const loss = stats.pkt_recv_loss ?? 0;
  const rtt = stats.rtt_ms ?? 0;
  if (loss > 20 || rtt > 400) return { label: "poor connection", variant: "destructive" };
  if (loss > 0 || rtt > 150) return { label: "unstable", variant: "secondary" };
  return { label: "good", variant: "default" };
}

export function IngestLiveStats() {
  const [status, setStatus] = useState<ConnStatus>("connecting");
  const [stats, setStats] = useState<IngestStatsPayload | null>(null);
  const [resetting, setResetting] = useState(false);
  const staleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const session = useSession();

  useEffect(() => {
    let ws: WebSocket | null = null;
    let cancelled = false;

    (async () => {
      const { data } = await supabase.auth.getSession();
      const token = data.session?.access_token;

      if (!token || cancelled) {
        return;
      }

      ws = new WebSocket(
        `${env.NEXT_PUBLIC_WS_SERVER_URL}/ws?role=subscriber&token=${encodeURIComponent(token)}&channels=streamwizard.ingest_stats`,
      );

      ws.onerror = (event) => {
        console.error("[IngestLiveStats] error", event);
      };

      ws.onopen = () => setStatus("connected");

      ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(event.data as string) as { type: string; payload: IngestStatsPayload };
          if (msg.type !== "streamwizard.ingest_stats") return;
          setStats(msg.payload);
          if (staleTimerRef.current) clearTimeout(staleTimerRef.current);
          staleTimerRef.current = setTimeout(() => setStats(null), STALE_MS);
        } catch {
          console.error("[IngestLiveStats] error parsing message", event.data);
        }
      };

      ws.onclose = () => setStatus("disconnected");
      ws.onerror = () => ws?.close();
    })();

    return () => {
      cancelled = true;
      ws?.close();
      if (staleTimerRef.current) clearTimeout(staleTimerRef.current);
    };

  }, []);

  const badge = stats ? qualityBadge(stats) : null;

  async function resetDelay() {
    setResetting(true);
    try {
      const result = await resetIngestDelay();
      if (!result.ok) toast.error(result.error ?? "Could not reset the delay.");
    } catch {
      toast.error("Could not reset the delay.");
    } finally {
      setResetting(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          Live ingest status
          {badge && <Badge variant={badge.variant}>{badge.label}</Badge>}
        </CardTitle>
        <CardDescription>
          {status === "connecting" && "Connecting…"}
          {status === "disconnected" && "Disconnected — refresh to retry."}
          {status === "connected" && !stats && "No active stream right now."}
          {status === "connected" && stats && `Receiving over ${stats.protocol.toUpperCase()}.`}
        </CardDescription>
      </CardHeader>
      {stats && (
        <CardContent className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
          <Stat label="Bitrate" value={stats.kbps != null ? `${Math.round(stats.kbps)} kbps` : "—"} />
          {stats.protocol !== "rtmp" && (
            <>
              <Stat label="RTT" value={stats.rtt_ms != null ? `${stats.rtt_ms.toFixed(0)} ms` : "—"} />
              <Stat
                label="Packet loss"
                value={stats.pkt_recv_loss != null ? `${stats.pkt_recv_loss}/s` : "—"}
              />
              <Stat
                label="Bandwidth est."
                value={stats.mbps_bandwidth != null ? `${stats.mbps_bandwidth.toFixed(1)} Mbps` : "—"}
              />
            </>
          )}
          {/* Auto-grow sessions only (SWIRL-393): the delay in use, and where it started. */}
          {stats.latency_start_ms != null && stats.latency_ms != null && (
            <div className="flex items-end gap-2">
              <Stat
                label="Delay"
                value={
                  stats.latency_ms === stats.latency_start_ms
                    ? seconds(stats.latency_ms)
                    : `${seconds(stats.latency_ms)} (start ${seconds(stats.latency_start_ms)})`
                }
              />
              {/* SWIRL-426: back to the start delay; the next stats sample shows it. */}
              <Button
                size="sm"
                variant="outline"
                aria-label={`Reset delay to ${seconds(stats.latency_start_ms)}`}
                disabled={resetting || stats.latency_ms === stats.latency_start_ms}
                onClick={resetDelay}
              >
                Reset delay
              </Button>
            </div>
          )}
        </CardContent>
      )}
    </Card>
  );
}

function seconds(ms: number): string {
  return `${(ms / 1000).toFixed(1)} s`;
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <p className="text-muted-foreground text-xs">{label}</p>
      <p className="font-medium">{value}</p>
    </div>
  );
}
