import { BACKUP_THRESHOLDS } from "@repo/backups";

// The rule catalog (monitoring plan v2.2 §4). The constants below are CODE
// DEFAULTS; admins can override warn/crit/forTicks/envs/enabled per rule via
// the alert_rule_config table (edited on /alerts/rules), which the engine
// passes into buildRules() on every tick. Query logic and rule identity stay
// here — only the numbers are database-tunable.

// --- Default thresholds ---
export const GPU_TEMP_WARN_C = 83;
export const GPU_TEMP_CRIT_C = 90;
export const VRAM_USED_WARN_PCT = 92;
export const NVENC_FPS_LOW = 28;
/** NVENC ASIC busy % — the true saturation signal for a streaming box
 *  (utilization.gpu is time-occupancy and excludes the encoder). */
export const ENCODER_UTIL_WARN_PCT = 90;
export const NODE_CPU_WARN_PCT = 90;
export const NODE_RAM_WARN_PCT = 92;
export const INGEST_BANDWIDTH_WARN_PCT = 80;
/** NIC capacity assumed for ingest boxes until it's self-reported. */
export const INGEST_NIC_CAPACITY_MBPS = 1000;
export const API_5XX_RATE_PCT = 5;
export const API_5XX_MIN_REQUESTS = 20;
export const API_P95_WARN_MS = 1500;
export const WS_AUTH_FAILURE_SPIKE = 30;
export const DB_ERROR_RATE_PCT = 5;
export const DB_ERROR_MIN_QUERIES = 20;
export const DISK_WARN_PCT = 85;
export const DISK_CRIT_PCT = 95;
export const SSL_WARN_DAYS = 14;
export const SSL_CRIT_DAYS = 3;
export const SUPABASE_DB_CPU_WARN_PCT = 80;
export const SUPABASE_DB_CPU_CRIT_PCT = 95;
export const SUPABASE_DB_CONN_WARN_PCT = 80;
export const SUPABASE_DB_CONN_CRIT_PCT = 95;
export const SUPABASE_DB_DISK_WARN_PCT = 80;
export const SUPABASE_DB_DISK_CRIT_PCT = 90;
export const SUPABASE_SCRAPE_SILENT_MIN = 10;
/** Deadlocks in the last 15 min above which supabase.deadlocks warns. 0 means
 * any deadlock at all — a healthy app should never produce one. */
export const SUPABASE_DEADLOCKS_WARN = 0;
/** Node agents write every 10s; 45s (4.5 missed samples) is decisively dead
 * without false-firing on a single hiccup. */
export const NODE_SILENT_AFTER_MS = 45 * 1000;
export const SERVICE_SILENT_AFTER_MIN = 5;
/** How long a single-crash alert stays visible after the crash. */
export const INSTANCE_CRASH_WINDOW_MIN = 10;
export const INSTANCE_CRASH_LOOP_COUNT = 3;
export const INSTANCE_CRASH_LOOP_WINDOW_MIN = 30;
/** ~95% of deliveries are chat messages, so a small channel with a quiet chat
 * goes 30m+ without an event; prod saw 13–180m gaps while healthy. */
export const EVENTSUB_SILENCE_MIN = 120;
/** How long the bot may sit in its reconnect loop before it's an incident.
 * Short blips stay silent; the Discord log channel still gets a row for each. */
export const EVENTSUB_DISCONNECTED_MIN = 2;
/** This many shards of one process down together fold into one alert. */
export const EVENTSUB_DISCONNECTED_COLLAPSE_SHARDS = 3;
/** The bot writes a heartbeat per shard every 30s; six missed ones is a dead process. */
export const EVENTSUB_HEARTBEAT_STALE_MIN = 3;
/** Share of a process's shards that may be down before it's degraded. */
export const EVENTSUB_SHARDS_DEGRADED_PCT = 25;
/** Below this many shards, eventsub.disconnected already says it all. */
export const EVENTSUB_SHARDS_DEGRADED_MIN_SHARDS = 2;
export const INGEST_STALL_MIN_SESSION_AGE_MS = 2 * 60 * 1000;
// The Rust ingest (SWIRL-151; its /health, via ingest-control's host_system).
/** |drift| between a phone's and the ingest's clock: real crystals stay under
 *  100 ppm; the playout clock follows at most 500 ppm (crit just below). */
export const INGEST_CLOCK_DRIFT_WARN_PPM = 200;
export const INGEST_CLOCK_DRIFT_CRIT_PPM = 450;
/** Playout clock behind its target: the ingest's own warning starts at
 *  100 ms (CLOCK_ERROR_WARN_US); 500 ms is a visible A/V or latency fault. */
export const INGEST_CLOCK_ERROR_WARN_MS = 100;
export const INGEST_CLOCK_ERROR_CRIT_MS = 500;
/** Window of the counter rules (sessions refused, lookup failures). */
export const INGEST_COUNTER_WINDOW = "5m";
/** Session ids refused because the session table or key ring was full,
 *  each counted once by the ingest: more than this in the window warns, so
 *  one phone or one packet cannot. */
export const INGEST_REFUSED_FULL_WARN = 20;
/** A phone retrying a dead rest-api fails once per 10 s negative TTL. */
export const INGEST_LOOKUP_FAILURES_WARN = 5;
export const INGEST_LOOKUP_FAILURES_CRIT = 30;
// Proxmox backups: the defaults live in @repo/backups so the /backups page
// and these rules share one source.
export const BACKUP_STALE_WARN_HOURS = BACKUP_THRESHOLDS.staleWarnHours;
export const BACKUP_STALE_CRIT_HOURS = BACKUP_THRESHOLDS.staleCritHours;
export const BACKUP_DATASTORE_WARN_PCT = BACKUP_THRESHOLDS.datastoreWarnPct;
export const BACKUP_DATASTORE_CRIT_PCT = BACKUP_THRESHOLDS.datastoreCritPct;
export const BACKUP_SOURCE_STALE_MIN = BACKUP_THRESHOLDS.sourceStaleMinutes;
// Proxmox VMs (vm.* rules). VM rules are opt-in per VM in web-admin; host rules
// are always on.
export const VM_CPU_WARN_PCT = 85;
export const VM_CPU_CRIT_PCT = 95;
export const VM_MEM_WARN_PCT = 90;
export const VM_MEM_CRIT_PCT = 97;
/** PSI io "some": share of time at least one task in the VM waited on IO. */
export const VM_IO_PRESSURE_WARN_PCT = 20;
export const VM_IO_PRESSURE_CRIT_PCT = 40;
// PVE hosts and their storages (always on).
export const VM_HOST_CPU_WARN_PCT = 85;
export const VM_HOST_CPU_CRIT_PCT = 95;
export const VM_HOST_MEM_WARN_PCT = 90;
export const VM_HOST_MEM_CRIT_PCT = 97;
export const VM_STORAGE_WARN_PCT = 85;
export const VM_STORAGE_CRIT_PCT = 95;
/** A VM (or host) that hasn't pushed to Influx for this long counts as gone.
 * PVE pushes every ~10 s, stopped guests too, so 90 s is nine missed pushes. */
export const VM_STALE_SECONDS = 90;
// Apps on the Dokploy server (app.* and server.* rules). One Telegraf on that
// host writes container and host data to the webserver bucket, prod org only.
/** How long a crash or an OOM kill keeps its alert open. */
export const APP_CRASH_WINDOW_MIN = 10;
/** Crashes in that window before app.crash fires: 1 is every crash. */
export const APP_CRASH_COUNT = 1;
export const APP_RESTART_LOOP_WINDOW_MIN = 15;
/** Stops outside a deploy, clean exit codes too: an app that swarm keeps
 * killing for a failing healthcheck exits 0 every time. */
export const APP_RESTART_LOOP_COUNT = 3;
export const APP_MEMORY_WARN_PCT = 80;
export const APP_MEMORY_CRIT_PCT = 100;
/**
 * The apps run without a memory limit, so app.memory_high compares against a
 * budget per app instead: well above the most each used in normal running
 * (prod data, October 2026). An app without a budget is not watched.
 */
export const APP_MEMORY_BUDGET_MB: Record<string, Record<string, number>> = {
  prod: {
    "web-streamwizard": 1536,
    "web-admin": 1536,
    "web-overlay": 1536,
    "rest-api": 1024,
    "ws-server": 512,
    "streamwizard-bot": 512,
    "discord-bot": 512,
    "obs-auto-switcher": 512,
    "alert-worker": 512,
  },
  staging: {
    "web-streamwizard": 768,
    "web-admin": 768,
    "web-overlay": 768,
    "rest-api": 384,
    "ws-server": 384,
    "streamwizard-bot": 384,
    "discord-bot": 384,
    "obs-auto-switcher": 384,
    "alert-worker": 384,
  },
  shared: {
    influxdb: 3072,
    dokploy: 2048,
    traefik: 512,
    "host-telegraf": 512,
    "dokploy-postgres": 512,
  },
};
/** Dokploy builds images on this server too, so short CPU spikes are normal:
 *  warn only, and only once it has held for several ticks (see server.cpu_high). */
export const SERVER_CPU_WARN_PCT = 90;
export const SERVER_MEM_WARN_PCT = 90;
/** Past this the kernel starts killing containers; server.oom_kill follows. */
export const SERVER_MEM_CRIT_PCT = 95;
export const SERVER_DISK_WARN_PCT = 80;
export const SERVER_DISK_CRIT_PCT = 90;
export const SERVER_OOM_WINDOW_MIN = 10;
/** Telegraf writes every 30 s: six missed writes. */
export const TELEGRAF_SILENT_MIN = 3;

// --- Rule constructors ---
// Each takes the full overrides record and resolves its own row by opts.id:
// effective value = override ?? code default. meta carries the defaults and
// units so the rules UI can render inputs without duplicating this file.
