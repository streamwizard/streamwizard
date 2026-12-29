import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@repo/supabase/types/supabase";

export type Env = "prod" | "staging" | "dev";
export type Severity = "warn" | "crit";

/** One entity breaching one rule on this tick. entityId is "" for
 * fleet/env-wide rules so it maps onto alert_state's default. */
export interface Breach {
  entityId: string;
  severity: Severity;
  value?: number;
  message: string;
  /** The node this happens on, when the entity isn't the node itself. A silent
   * node explains it, see suppressRedundantNodeAlerts. */
  nodeId?: string;
}

export interface ProbeResult {
  id: string;
  ok: boolean;
  /** What the service says about its own connection; undefined when it doesn't say. */
  ready?: boolean;
  /** The services it says it can't reach. */
  unreachable?: string[];
  /** The commit the service says it was built from. */
  commit?: string;
  statusCode?: number;
  error?: string;
  latencyMs: number;
}

/** The slice of an obs_nodes / ingest_nodes row the alert-worker needs. */
export interface RegistryNode {
  id: string;
  name: string;
  status: string;
  maintenance: boolean;
  createdAt: string;
  apiUrl?: string | null;
  tailscaleIp?: string | null;
  /** Speed of an ingest node's network card. Null when nobody set it. */
  nicCapacityMbps?: number | null;
}

export interface LiveIngestSession {
  sessionId: string;
  startedAt: string;
}

/** The admin's per-VM alert opt-in (proxmox_vm_alert_settings). VM state
 * itself comes from Influx, read by the proxmox rules. */
export interface ProxmoxVmAlertSetting {
  /** PVE node name, e.g. "pve1". */
  host: string;
  vmid: number;
  /** vm.* rule ids switched on for this VM; empty = no alerts. */
  rules: string[];
}

export interface Registry {
  obsNodes: RegistryNode[];
  ingestNodes: RegistryNode[];
  /** Services expected to write http_request continuously. */
  services: string[];
  liveIngestSessions: LiveIngestSession[];
  anyChannelLive: boolean;
  proxmoxVmAlertSettings: ProxmoxVmAlertSetting[];
}

export interface EnvContext {
  env: Env;
  now: Date;
  supabase: SupabaseClient<Database>;
  registry: Registry;
  probeResults: Map<string, ProbeResult>;
}

/** One editable numeric threshold on a rule. `default` is the code default;
 * the effective value may be overridden per rule via alert_rule_config. */
export interface RuleKnob {
  default: number;
  unit: string;
  direction: "above" | "below";
}

/** UI metadata: which knobs exist and what the code defaults are. */
export interface RuleMeta {
  warn?: RuleKnob;
  crit?: RuleKnob;
  defaultForTicks: number;
  /** undefined = all three envs by default. */
  defaultEnvs?: Env[];
  /** false = off unless an admin enables it on /alerts/rules. */
  defaultEnabled?: boolean;
}

/** A row of alert_rule_config mapped to engine terms. All-null (or a missing
 * record entirely) means the code default applies. */
export interface RuleOverride {
  enabled?: boolean;
  warn?: number | null;
  crit?: number | null;
  forTicks?: number | null;
  envs?: Env[] | null;
}

export type RuleOverrides = Record<string, RuleOverride>;

export interface AlertRule {
  id: string;
  title: string;
  /** Which environments the rule runs in; undefined = all three. */
  envs?: Env[];
  /** Consecutive breaching ticks before the alert fires. */
  forTicks: number;
  /** false = admin disabled via alert_rule_config; skipped at evaluation but
   * kept in the state machine so a firing alert resolves cleanly. */
  enabled?: boolean;
  /** The rule asks who is live right now, so it only runs on a snapshot from
   * this very pass, not on the last good one. */
  needsFreshSnapshot?: boolean;
  meta?: RuleMeta;
  evaluate(ctx: EnvContext): Promise<Breach[]>;
  /** Which of the entities with an open alert this pass had no data about.
   * Those alerts stay open: only good data closes an alert. Left out by rules
   * that count events, where nothing in the window is the good news. */
  withoutData?(ctx: EnvContext, openEntityIds: readonly string[]): Promise<string[]>;
}

/** Last-known resource stats for the node an alert is about; the engine
 * fills these from the latest Influx samples so a "node down" message can
 * show what the box looked like right before it went dark. */
export interface NodeStats {
  cpuPct?: number;
  memUsedMb?: number;
  memTotalMb?: number;
  diskPct?: number;
  /** rx+tx, ingest hosts only. */
  bandwidthMbps?: number;
  gpuTempC?: number;
  vramUsedMb?: number;
  vramTotalMb?: number;
  runningInstances?: number;
  maxInstances?: number;
}

export interface NodeInfo {
  kind: "obs" | "ingest" | "vm";
  name: string;
  /** Ingest: tailscale IP. OBS: api URL. */
  address?: string;
  /** VM only: the PVE_HOSTS name it runs on. */
  host?: string;
  stats?: NodeStats;
}

/** What the notifier sends after state transitions are computed. */
export interface AlertNotification {
  kind: "fired" | "resolved" | "renotified";
  ruleId: string;
  ruleTitle: string;
  env: Env;
  entityId: string;
  /** Human-friendly entity name (e.g. "test (100.64.0.10)"); the engine
   * resolves it from the registry, entityId stays the stable key. */
  entityLabel?: string;
  /** Set when the entity is a registry node — name, address, last stats. */
  node?: NodeInfo;
  severity: Severity;
  value?: number;
  message: string;
  /** When the alert first started firing (for "firing since" rendering). */
  firedAt?: string | null;
  /** The previous attempt reached no channel; this is the same message again. */
  resend?: boolean;
}
