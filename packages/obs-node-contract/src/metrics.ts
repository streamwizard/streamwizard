// What a node pushes over GET /admin/metrics/stream, and answers on
// /metrics/snapshot. A field added from now on has to be optional: nodes update
// later than web-admin, and an older one doesn't send it.

export interface HostMetrics {
  gpu_name: string;
  vram_used_mb: number;
  vram_total_mb: number;
  gpu_util_pct: number;
  mem_controller_util_pct: number;
  nvenc_avg_fps: number;
  /**
   * Active NVENC encode sessions. nvenc_avg_fps reads 0 without any, so it only
   * says something while this is above 0.
   */
  nvenc_sessions: number;
  gpu_temp_c: number;
  cpu_pct: number;
  ram_used_mb: number;
  ram_total_mb: number;
  rx_bytes_per_sec: number;
  tx_bytes_per_sec: number;
  /** Root filesystem usage; left out when statfs fails. */
  disk_used_pct?: number;
  // gpu_util_pct above is time-occupancy: it DROPS when clocks boost under
  // encode load and excludes the NVENC ASIC entirely. These three are the
  // honest load signals; left out when the board reports "[N/A]".
  /** NVENC ASIC busy %. */
  encoder_util_pct?: number;
  power_draw_w?: number;
  sm_clock_mhz?: number;
}

export interface ContainerMetrics {
  cpu_pct: number;
  ram_used_mb: number;
  ram_limit_mb: number;
  vram_used_mb: number;
  rx_bytes_per_sec: number;
  tx_bytes_per_sec: number;
}

export interface MetricsPayload {
  timestamp: string;
  host: HostMetrics;
  /** By instance id. An instance whose sample failed is left out. */
  containers: Record<string, ContainerMetrics>;
}

/**
 * The frames of the stream, after Twitch EventSub's session messages: a
 * welcome, then a notification per sample. A client that gets nothing within
 * `keepalive_timeout_seconds` connects again.
 */
export type MetricsFrame =
  | { type: "session_welcome"; session: { id: string; keepalive_timeout_seconds: number } }
  | { type: "session_keepalive" }
  | { type: "session_reconnect"; session: { reconnect_url: string } }
  | { type: "notification"; payload: MetricsPayload };
