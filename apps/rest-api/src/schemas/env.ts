import { z } from "zod";
import { isServiceSigningJwk, SERVICE_SIGNING_JWK_ERROR } from "@repo/service-token/signing-jwk";
import { parseNodeTokenJwks } from "@/lib/node-token-jwks";

/** One ingest address the phone app sends its bonded stream to (LIVE_INGEST_ENDPOINTS). */
const liveIngestEndpointSchema = z.object({
  // A hostname or an IP literal.
  host: z.string().trim().min(1).max(253),
  port: z.number().int().min(1).max(65535),
});
const liveIngestEndpointsSchema = z.array(liveIngestEndpointSchema).max(32);
export type LiveIngestEndpoint = z.infer<typeof liveIngestEndpointSchema>;

/**
 * StreamWizard Live latency budget range in milliseconds, the protocol's
 * (the phone's latency_ms and LIVE_MAX_LATENCY_MS): an ingest node and the
 * phone refuse a session outside it.
 */
export const LIVE_LATENCY_MS_MIN = 800;
export const LIVE_SESSION_LATENCY_MS_MAX = 10000;
/** LIVE_LATENCY_MS range top and default: apps before SWIRL-374 refuse a create answer over 5000 ms. */
export const LIVE_LATENCY_MS_MAX = 5000;
export const LIVE_LATENCY_MS_DEFAULT = 2000;
/**
 * Default of LIVE_MAX_LATENCY_MS: ingest builds before SWIRL-374 refuse a
 * session over 5000 ms (§4.10 versioning gate).
 */
export const LIVE_MAX_LATENCY_MS_DEFAULT = 5000;

/**
 * StreamWizard Live session lifetime range and default in seconds
 * (LIVE_SESSION_LIFETIME_S). 86400 is the protocol's upper bound: an ingest
 * node clamps an expiry further ahead and forgets spent session ids after
 * 24 hours.
 */
export const LIVE_SESSION_LIFETIME_S_MIN = 60;
export const LIVE_SESSION_LIFETIME_S_MAX = 86400;
export const LIVE_SESSION_LIFETIME_S_DEFAULT = 86400;

/**
 * OBS plugin session latency budget range and default in milliseconds
 * (LIVE_PLUGIN_LATENCY_MS). The ingest-to-plugin hop is one link between
 * datacenters, so its budget is far below the phone's.
 */
export const LIVE_PLUGIN_LATENCY_MS_MIN = 100;
export const LIVE_PLUGIN_LATENCY_MS_MAX = 2000;
export const LIVE_PLUGIN_LATENCY_MS_DEFAULT = 300;

/**
 * OBS plugin session lifetime range and default in seconds
 * (LIVE_PLUGIN_SESSION_LIFETIME_S). The same protocol bound as
 * LIVE_SESSION_LIFETIME_S.
 */
export const LIVE_PLUGIN_SESSION_LIFETIME_S_MIN = 60;
export const LIVE_PLUGIN_SESSION_LIFETIME_S_MAX = 86400;
export const LIVE_PLUGIN_SESSION_LIFETIME_S_DEFAULT = 86400;

/**
 * An optional JSON array of {"host","port"} ingest addresses: unset, blank
 * or [] gives an empty list, a malformed value stops boot.
 */
function ingestEndpointList() {
  return z
    .string()
    .optional()
    .transform((raw, ctx) => {
      if (!raw?.trim()) return [];
      let json: unknown;
      try {
        json = JSON.parse(raw);
      } catch {
        json = undefined;
      }
      const parsed = liveIngestEndpointsSchema.safeParse(json);
      if (!parsed.success) {
        ctx.addIssue({ code: "custom", message: 'must be a JSON array of {"host": string, "port": 1-65535}' });
        return z.NEVER;
      }
      return parsed.data;
    });
}

/**
 * An optional whole number in min..max (at most 5 digits): unset or blank
 * gives the default, anything else stops boot. Never clamped.
 */
function wholeNumberInRange(min: number, max: number, fallback: number, unit: string) {
  return z
    .string()
    .optional()
    .transform((raw, ctx) => {
      const value = raw?.trim();
      if (!value) return fallback;
      const n = /^\d{1,5}$/.test(value) ? Number(value) : NaN;
      if (!(n >= min && n <= max)) {
        ctx.addIssue({ code: "custom", message: `must be a whole number of ${unit}, ${min}-${max}` });
        return z.NEVER;
      }
      return n;
    });
}

/** An optional "x.y.z" minimum client build: unset or blank is no minimum, anything else stops boot. */
function minimumVersion() {
  return z
    .string()
    .optional()
    .transform((raw, ctx) => {
      const value = raw?.trim();
      if (!value) return undefined;
      if (!/^\d{1,5}\.\d{1,5}\.\d{1,5}$/.test(value)) {
        ctx.addIssue({ code: "custom", message: "must be a version x.y.z" });
        return z.NEVER;
      }
      return value;
    });
}

export const envSchema = z.object({
  NODE_ENV: z.enum(["development", "staging", "production"]).default("development"),
  // Read by @repo/sentry (and @repo/posthog/server) as the environment name,
  // before NODE_ENV. Usually unset on the Bun services.
  APP_ENV: z.string().optional(),
  PORT: z.coerce.number().int().positive().default(8080),

  // Supabase
  SUPABASE_URL: z.string().url(),
  SUPABASE_PUBLIC_KEY: z.string().min(1),
  SUPABASE_SECRET_KEY: z.string().min(1),
  TOKEN_ENCRYPTION_KEY: z.string().min(1),

  // Twitch
  TWITCH_CLIENT_ID: z.string().min(1),
  TWITCH_CLIENT_SECRET: z.string().min(1),
  TWITCH_WEBHOOK_SECRET: z.string().min(1),

  // Public URL returned to nodes during /claim so they know where to send requests
  STREAMWIZARD_API_URL: z.string().url(),

  // S3 BUCKET OBS
  OBS_S3_ACCESS_KEY: z.string().min(1),
  OBS_S3_BUCKET: z.string().min(1),
  OBS_S3_ENDPOINT: z.url(),
  OBS_S3_REGION: z.string().min(1),
  OBS_S3_SECRET_KEY: z.string().min(1),

  // Tailscale OAuth client, scoped to auth_keys for tag:ingest-node and
  // tag:obs-node. Used by /api/ingest-nodes/claim and /api/obs-nodes/claim (via
  // lib/tailscale.ts) to mint a fresh, single-use, tagged auth key per node
  // instead of requiring an admin to paste one in by hand.
  TAILSCALE_OAUTH_CLIENT_ID: z.string().min(1),
  TAILSCALE_OAUTH_CLIENT_SECRET: z.string().min(1),

  // Replicas (SWIRL-422). Exactly one container runs the background jobs
  // (viewer poller, token validator, sweeps, schedulers). Default true so a
  // single container keeps them; the extra replicas set RUN_JOBS=false.
  RUN_JOBS: z.stringbool().default(true),
  // Redis/Valkey shared by the replicas (lib/redis.ts): security lockouts
  // (lib/shared-attempt-limiter.ts, middleware/security/brute-force.ts),
  // EventSub dedupe, single-use instance-create tokens, the stream.offline
  // marker. Unset: all of it lives in this process.
  REDIS_URL: z.string().url().optional(),

  // Sentry. Staging and production share one Doppler config, so the DSN is
  // namespaced per app; SENTRY_DSN is the fallback for the per-app dev configs.
  SENTRY_DSN_REST_API: z.string().url().optional(),
  SENTRY_DSN: z.string().url().optional(),
  SENTRY_RELEASE: z.string().optional(),

  // PostHog (server-side capture; analytics silently off when unset)
  POSTHOG_KEY: z.string().min(1).optional(),
  POSTHOG_HOST: z.string().url().optional(),
  // Comma-separated account ids that objected; nothing is sent for them.
  POSTHOG_OPT_OUT_USER_IDS: z.string().optional(),

  // Shared CDN bucket, for removing a user's ticket attachments when Twitch
  // revokes StreamWizard (user.authorization.revoke). Optional: without all
  // four the account is still deleted and the skipped purge is reported.
  R2_ACCOUNT_ID: z.string().min(1).optional(),
  R2_ACCESS_KEY_ID: z.string().min(1).optional(),
  R2_SECRET_ACCESS_KEY: z.string().min(1).optional(),
  R2_ASSETS_BUCKET: z.string().min(1).optional(),

  // InfluxDB — one org per environment, buckets are fixed in @repo/metrics.
  // INFLUXDB_TOKEN is the env's shared token (scripts/influx-setup.sh). The
  // optional node tokens override it with one write-only on the obs-nodes /
  // ingest-nodes bucket. Either way the token is relayed to nodes in the
  // /claim response so they can report host + instance metrics without a
  // manual .env edit per node. Optional: a claim still succeeds without
  // these, it just omits them from the response (see modules/ingest-nodes/claim.ts /
  // modules/obs-nodes/node/claim.ts), same as install.sh already tolerates a missing tailscale_authkey.
  INFLUXDB_URL: z.string().url().optional(),
  INFLUXDB_ORG: z.string().optional(),
  INFLUXDB_TOKEN: z.string().optional(),
  INFLUXDB_OBS_NODE_TOKEN: z.string().optional(),
  INFLUXDB_INGEST_NODE_TOKEN: z.string().optional(),

  // ws-server: broadcasts, revokes and the ingest session registry, each
  // signed with WS_SERVICE_SIGNING_JWK (@repo/service-token).
  WS_SERVER_URL: z.string().optional(),
  // Ed25519 private JWK this service signs its ws-server tokens with
  // (@repo/service-token reads it). Secret. Optional: without it every
  // ws-server call is skipped as unconfigured; a malformed one stops boot.
  WS_SERVICE_SIGNING_JWK: z
    .string()
    .min(1)
    .refine(isServiceSigningJwk, SERVICE_SIGNING_JWK_ERROR)
    .optional(),
  // The ws-server address ingest nodes dial (POST /api/ingest-nodes/me/ws-token).
  // Only needed when it differs from WS_SERVER_URL, e.g. rest-api reaches
  // ws-server on an internal address the nodes can't, or a local Docker node
  // needs host.docker.internal instead of localhost.
  WS_SERVER_NODE_URL: z.string().optional(),

  // Go-live posts in the StreamWizard Discord (SW-336): stream.online posts an
  // embed in the guild's live channel through Discord REST, stream.offline
  // edits it. Optional and paired: without both, the Discord step is skipped
  // and everything else in the handlers runs as before.
  DISCORD_BOT_TOKEN: z.string().min(1).optional(),
  DISCORD_GUILD_ID: z.string().min(1).optional(),

  // Proxmox backup monitoring. Prod only:
  // without PBS_URL + PBS_NAMESPACE + both token vars the poller never starts.
  // The token only holds DatastoreAudit, so it can read backup metadata but
  // never change, restore or delete anything.
  PBS_URL: z.string().url().optional(),
  PBS_DATASTORE: z.string().min(1).default("nas-backups"),
  PBS_NAMESPACE: z.string().min(1).optional(),
  PBS_TOKEN_ID: z.string().min(1).optional(),
  PBS_TOKEN_SECRET: z.string().min(1).optional(),
  // JSON array of {name, url, tokenId, tokenSecret}, one per PVE host
  // (PVEAuditor tokens). Parsed in modules/backups/config.ts.
  PVE_HOSTS: z.string().optional(),
  // Backups run once a day and webhooks report each run (plus a poll a
  // minute later), so the scheduled poll is only the safety net: every 6 h.
  // "Poll now" on /backups forces one.
  BACKUP_POLL_SECONDS: z.coerce.number().int().min(60).default(6 * 60 * 60),
  // Shared secret the Proxmox webhook targets send in X-Proxmox-Webhook-Token
  // (stored as a notification secret on each host). Unset = receiver off.
  BACKUP_WEBHOOK_SECRET: z.string().min(32).optional(),

  // Bearer secret for /internal/* (server-to-server from web-admin). Unset =
  // those routes answer 404.
  REST_API_INTERNAL_SECRET: z.string().min(32).optional(),

  // Blog and guides (jobs/cms-scheduler.ts). CMS_SITE_URL is
  // web-streamwizard's origin; the scheduler POSTs {url}/api/revalidate with
  // the secret it shares with web-streamwizard and web-admin. Optional and
  // paired: without both, scheduled posts still go live on time and the
  // site catches up within the hour.
  CMS_SITE_URL: z.string().url().optional(),
  CMS_REVALIDATE_SECRET: z.string().min(32).optional(),

  // StreamWizard Live: the ingest addresses POST /api/live/sessions hands the
  // phone app, as a JSON array of {"host","port"}. Not a secret. Optional:
  // unset or [] makes that route answer 503; a malformed value stops boot.
  LIVE_INGEST_ENDPOINTS: ingestEndpointList(),

  // StreamWizard Live: the latency budget of a new session whose phone sends
  // no latency_ms (apps before SWIRL-374), in ms. The session stores it, and
  // the create answer and the node lookup state it, so the phone and the
  // ingest node use the same one. Not a secret. Unset or empty: 2000. Must
  // be a whole number in 800..5000 (old apps refuse more) and at most
  // LIVE_MAX_LATENCY_MS, else boot stops.
  LIVE_LATENCY_MS: wholeNumberInRange(LIVE_LATENCY_MS_MIN, LIVE_LATENCY_MS_MAX, LIVE_LATENCY_MS_DEFAULT, "milliseconds"),
  // StreamWizard Live: the highest latency budget a new session gets, in ms.
  // A phone asking for more is capped to it (the answer's latency_ms says
  // so). Ingest builds before SWIRL-374 refuse over 5000, so: 5000 until
  // every ingest node runs the new build, then 10000. Unset or empty: 5000.
  // Must be a whole number in 800..10000, else boot stops.
  LIVE_MAX_LATENCY_MS: wholeNumberInRange(LIVE_LATENCY_MS_MIN, LIVE_SESSION_LATENCY_MS_MAX, LIVE_MAX_LATENCY_MS_DEFAULT, "milliseconds"),

  // StreamWizard Live: how long a session lasts after it is created or
  // renewed, in seconds (expires_at and expires_in in POST /api/live/sessions
  // and .../renew). Not a secret. Unset or empty: 86400. Must be a whole
  // number in 60..86400, else boot stops.
  LIVE_SESSION_LIFETIME_S: wholeNumberInRange(
    LIVE_SESSION_LIFETIME_S_MIN,
    LIVE_SESSION_LIFETIME_S_MAX,
    LIVE_SESSION_LIFETIME_S_DEFAULT,
    "seconds",
  ),

  // OBS plugin sessions (POST /api/obs-plugin/sessions, the plugin side of
  // StreamWizard Live). Same shapes and boot rules as the three LIVE_*
  // settings above, with their own values. Not secrets.
  //
  // The ingest addresses the plugin connects to (the node's plugin port, not
  // the phone port). Unset or [] makes the create route answer 503.
  LIVE_PLUGIN_INGEST_ENDPOINTS: ingestEndpointList(),
  // latency_ms of every plugin session, in the create answer and the node
  // lookup. Unset or empty: 300. A whole number in 100..2000, else boot stops.
  LIVE_PLUGIN_LATENCY_MS: wholeNumberInRange(
    LIVE_PLUGIN_LATENCY_MS_MIN,
    LIVE_PLUGIN_LATENCY_MS_MAX,
    LIVE_PLUGIN_LATENCY_MS_DEFAULT,
    "milliseconds",
  ),
  // How long a plugin session lasts after it is created or renewed. Unset
  // or empty: 86400. A whole number in 60..86400, else boot stops.
  LIVE_PLUGIN_SESSION_LIFETIME_S: wholeNumberInRange(
    LIVE_PLUGIN_SESSION_LIFETIME_S_MIN,
    LIVE_PLUGIN_SESSION_LIFETIME_S_MAX,
    LIVE_PLUGIN_SESSION_LIFETIME_S_DEFAULT,
    "seconds",
  ),

  // StreamWizard Live minimum client builds (SWIRL-149): POST
  // /api/live/sessions and POST /api/obs-plugin/sessions answer 426 "please
  // update" to an Android app or OBS plugin below it
  // (modules/live-sessions/client-version.ts). Not secrets. Unset or empty:
  // no minimum. Must be x.y.z, else boot stops.
  LIVE_MIN_APP_VERSION: minimumVersion(),
  LIVE_PLUGIN_MIN_VERSION: minimumVersion(),

  // Private half (Ed25519 JWK with kid, read by @repo/node-token's signNodeToken), so POST
  // /api/live/cloud-obs/start can sign the 60-second node token the web app also signs. A secret.
  // Optional: without it that route answers 503 not_configured.
  NODE_TOKEN_SIGNING_JWK: z.string().optional(),

  // Public half of the node-token key pair (@repo/node-token) as a JWKS,
  // {"keys":[...]}. Sent to OBS nodes in GET /api/obs-nodes/me so they can verify
  // the 60-second tokens web-admin and web-streamwizard sign for them. Not a
  // secret, and one value per environment, not per node. Several keys may be
  // listed during a rotation. A private key here is refused at boot so it
  // can never reach a node. Optional: without it /me sends null.
  NODE_TOKEN_PUBLIC_JWKS: z
    .string()
    .optional()
    .transform((raw, ctx) => {
      if (!raw) return null;
      const jwks = parseNodeTokenJwks(raw);
      if (!jwks) {
        ctx.addIssue({ code: "custom", message: "must be a JWKS of Ed25519 public keys, each with a kid" });
        return z.NEVER;
      }
      return jwks;
    }),
}).refine((env) => env.LIVE_LATENCY_MS <= env.LIVE_MAX_LATENCY_MS, {
  message: "LIVE_LATENCY_MS must be at most LIVE_MAX_LATENCY_MS",
  path: ["LIVE_LATENCY_MS"],
});

export type Env = z.infer<typeof envSchema>;
