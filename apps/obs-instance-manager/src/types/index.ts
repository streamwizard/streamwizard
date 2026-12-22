import type { JWK } from "jose";
import type { NodeTokenClaims } from "@/services/auth/node-token";

export type InstanceStatus = "creating" | "running" | "stopped" | "error";

// Mirrors the obs_nodes row returned verbatim by GET /api/obs-nodes/me (plus
// command_key_hash). Keep it in sync with the table: memory_mb/cpu_quota/
// vram_mb/shm_size were dropped from obs_nodes in migration
// 20260704000000_obs_nodes_self_report_capacity, but stayed declared here, so
// reading node.memory_mb type-checked and returned undefined at runtime --
// which is what broke every metrics persistence pass.
export interface Node {
  id: string;
  name: string;
  max_instances: number;
  // Self-reported hardware inventory, populated at claim time by install.sh.
  // Null until the node has linked, so never write these to Influx unguarded.
  total_vram_mb: number | null;
  ram_total_mb: number | null;
  cpu_cores: number | null;
  storage_total_mb: number | null;
  gpu_model: string | null;
  hostname: string | null;
  gpu_bus_id: string;
  // Consumer NVIDIA drivers cap concurrent NVENC sessions (8 as of the 500+
  // driver series) independent of VRAM headroom; Quadro/RTX-A cards have no
  // such cap. null means unlimited (pro-card nodes).
  max_encoder_sessions: number | null;
  // SHA-256 hash of this node's obs_command key. The obs-auto-switcher presents
  // the plaintext as a Bearer on the /obs route; we only ever hold the hash.
  // null when no command key has been provisioned yet.
  command_key_hash: string | null;
  // Public keys (JWKS) that verify the node tokens web-admin and
  // web-streamwizard sign for calls to this node. One set per environment,
  // shared by every node. null/absent until rest-api has NODE_TOKEN_PUBLIC_JWKS.
  // Every key carries `svc`, the signer it belongs to (see node-token-policy.ts).
  node_token_jwks?: { keys: (JWK & { svc?: string })[] } | null;
  created_at: string;
}

export interface Instance {
  id: string;
  user_id: string;
  node_id: string;
  container_id: string | null;
  container_name: string;
  resolution: string;
  status: InstanceStatus;
  vram_allocated_mb: number;
  memory_mb: number;
  cpu_quota: number;
  shm_size: string;
  subscription_id: string | null;
  // No password columns: rest-api never sends them to a node. The plaintext
  // OBS WebSocket / VNC passwords come from services/cache/instance-secrets-cache.
  storage_quota_mb: number;
  used_storage_bytes: number;
  // Names the plan-owned OBS template folder in S3 (obs-templates/<name>/) whose
  // profile (resolution/fps/encoder) is pulled fresh on every start. Null on rows
  // created before this column existed -- callers fall back to DEFAULT_TEMPLATE.
  config_template: string | null;
  created_at: string;
}

export interface CloudObsPlanLimits {
  resolution: string;
  fps: number;
  max_instances: number;
  memory_mb: number;
  cpu_quota: number;
  shm_size: string;
  vram_mb: number;
  // Plan-owned OBS template folder under obs-templates/. Optional: plans seeded
  // before this key exists fall back to DEFAULT_TEMPLATE.
  config_template?: string;
}

export interface HostMetrics {
  gpu_name: string;
  vram_used_mb: number;
  vram_total_mb: number;
  gpu_util_pct: number;
  mem_controller_util_pct: number;
  nvenc_avg_fps: number;
  // Active NVENC encode sessions. Distinguishes idle from streaming
  // instances: averageFps reads 0 with zero sessions, so alerting on encode
  // FPS is only meaningful while this is > 0.
  nvenc_sessions: number;
  gpu_temp_c: number;
  cpu_pct: number;
  ram_used_mb: number;
  ram_total_mb: number;
  rx_bytes_per_sec: number;
  tx_bytes_per_sec: number;
  /** Root filesystem usage; omitted when statfs fails. */
  disk_used_pct?: number;
  // gpu_util_pct above is time-occupancy: it DROPS when clocks boost under
  // encode load and excludes the NVENC ASIC entirely. These three are the
  // honest load signals; omitted when the board reports "[N/A]".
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
  containers: Record<string, ContainerMetrics>;
}

export interface AppVariables {
  userId: string;
  // The verified node token -- the only credential authMiddleware accepts.
  nodeToken: NodeTokenClaims;
  // The node token itself, for the one route that forwards it (POST
  // /instances, to rest-api).
  nodeTokenRaw: string;
}

