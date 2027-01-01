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
/** Speed of an ingest node's network card when web-admin has none for it. */
export const INGEST_NIC_CAPACITY_MBPS = 1000;
export const API_5XX_RATE_PCT = 5;
export const API_5XX_MIN_REQUESTS = 20;
export const API_P95_WARN_MS = 1500;
/** Points left in a Twitch rate limit bucket. Twitch gives 800 a minute, and refills all the time. */
export const TWITCH_RATE_LIMIT_WARN = 100;
export const TWITCH_RATE_LIMIT_CRIT = 20;
/** Share of our Twitch calls with a 5xx or no answer. Twitch has short hiccups that need nothing from us. */
export const TWITCH_ERROR_RATE_PCT = 20;
export const TWITCH_ERROR_MIN_CALLS = 20;
export const WS_AUTH_FAILURE_SPIKE = 30;
export const DB_ERROR_RATE_PCT = 5;
export const DB_ERROR_MIN_QUERIES = 20;
export const DISK_WARN_PCT = 85;
export const DISK_CRIT_PCT = 95;
/** How long the Discord bot may be without its connection. It reconnects by
 * itself, usually within seconds. */
export const DISCORD_DISCONNECTED_MIN = 2;
export const SSL_WARN_DAYS = 14;
export const SSL_CRIT_DAYS = 3;
/** A domain name is renewed by hand or by card, so it needs more time than a certificate. */
export const DOMAIN_WARN_DAYS = 30;
export const DOMAIN_CRIT_DAYS = 7;
export const SUPABASE_DB_CPU_WARN_PCT = 80;
export const SUPABASE_DB_CPU_CRIT_PCT = 95;
export const SUPABASE_DB_CONN_WARN_PCT = 80;
export const SUPABASE_DB_CONN_CRIT_PCT = 95;
export const SUPABASE_DB_DISK_WARN_PCT = 80;
export const SUPABASE_DB_DISK_CRIT_PCT = 90;
export const SUPABASE_SCRAPE_SILENT_MIN = 10;
/** Errors Sentry refused in 24 hours. A few are a short burst; more means the
 *  quota is used up. */
export const SENTRY_REFUSED_WARN = 10;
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
/** The CMS scheduler finishes a run every 30s. One slow run (a site that
 * doesn't answer) can take a few minutes, so this is ten missed ones. */
export const CMS_SCHEDULER_SILENT_MIN = 5;
/** Rounds a repeating job may miss before job.stopped warns. */
export const JOB_MISSED_RUNS = 2;
/** On top of that, and after every restart. Above the longest first delay (7 min) plus a slow pass. */
export const JOB_GRACE_MIN = 30;
/** Refreshes the site may miss before it's an alert. Each was tried for an hour. */
export const CMS_REFRESH_MISSED_WARN = 0;
/** How long a missed refresh stays an alert. */
export const CMS_REFRESH_MISSED_WINDOW = "1h";
// Stream output (stream.* rules), from the obs_output stats OBS reports.
/** Share of frames the network output dropped within the lookback. */
export const STREAM_DROPPED_WARN_PCT = 1;
export const STREAM_DROPPED_CRIT_PCT = 5;
/** OBS's congestion estimate, as a percent, averaged over the lookback. */
export const STREAM_CONGESTION_WARN_PCT = 30;
export const STREAM_CONGESTION_CRIT_PCT = 60;
/** "Sustained": the dropped-frames and congestion rules read this much history. */
export const STREAM_LOOKBACK_MIN = 2;
/** Below this many frames in the lookback a drop rate means little (a stream
 * that just started or stopped); about 30s at 30 fps. */
export const STREAM_MIN_FRAMES = 900;
export const STREAM_RECONNECT_LOOP_COUNT = 3;
export const STREAM_RECONNECT_LOOP_WINDOW_MIN = 10;
export const INGEST_STALL_MIN_SESSION_AGE_MS = 2 * 60 * 1000;
// What an ingest node says in its health frames (ingest.clock_* and the two counting rules).
/** How far a phone's clock and the node's drift apart. Real ones stay under 100
 * ppm, and the playout clock follows at most 500 ppm. */
export const INGEST_CLOCK_DRIFT_WARN_PPM = 200;
export const INGEST_CLOCK_DRIFT_CRIT_PPM = 450;
/** Two minutes. The node reports a drift from the fourth second of a stream on,
 * and that first estimate can be hundreds of ppm off for up to a minute. A clock
 * that is really wrong stays wrong. */
export const INGEST_CLOCK_FOR_TICKS = 8;
/** How far the playout clock is off its target. The ingest logs a warning of its
 * own from 100 ms; half a second is a delay the viewer notices. */
export const INGEST_CLOCK_ERROR_WARN_MS = 100;
export const INGEST_CLOCK_ERROR_CRIT_MS = 500;
/** How far back the counting rules look. */
export const INGEST_COUNTER_WINDOW = "5m";
/** Sessions refused because the node was full. The node counts each session
 * once, so one phone that keeps trying doesn't get here. */
export const INGEST_REFUSED_FULL_WARN = 20;
/** Session checks at rest-api without a usable answer, of all streams of a node
 * together. A running phone is checked once a minute, so one that never gets an
 * answer is a warning. With 200 phones a gap of ten seconds is critical. */
export const INGEST_LOOKUP_FAILURES_WARN = 3;
export const INGEST_LOOKUP_FAILURES_CRIT = 30;
// Proxmox backups: the defaults live in @repo/backups so the /backups page
// and these rules share one source.
export const BACKUP_STALE_WARN_HOURS = BACKUP_THRESHOLDS.staleWarnHours;
export const BACKUP_STALE_CRIT_HOURS = BACKUP_THRESHOLDS.staleCritHours;
export const BACKUP_SIZE_DROP_WARN_PCT = BACKUP_THRESHOLDS.sizeDropWarnPct;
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
/** Share of a website's answers that may be a 5xx, over APP_ERRORS_WINDOW. */
export const APP_ERRORS_WARN_PCT = 5;
export const APP_ERRORS_CRIT_PCT = 25;
/** Fewer errors than this say little on a quiet site. */
export const APP_ERRORS_MIN = 5;
export const APP_ERRORS_WINDOW = "5m";
/** Share of a website's requests that may take over 1.2 s, over APP_SLOW_WINDOW.
 * Traefik only counts in steps, so there is no p95. A page does more than an
 * API call, so this is about a site that is slow for many, not for a few. */
export const APP_SLOW_WARN_PCT = 25;
/** Fewer slow requests than this say little on a quiet site. */
export const APP_SLOW_MIN = 10;
export const APP_SLOW_WINDOW = "10m";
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
    "workflow-engine": 512,
    "workflow-redis": 512,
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
    "workflow-engine": 384,
    "workflow-redis": 384,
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
