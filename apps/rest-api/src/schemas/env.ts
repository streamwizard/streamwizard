import { z } from "zod";
import { certificateFingerprintSchema } from "@repo/proxmox";
import { serviceJwksJson } from "@repo/service-token/jwks";
import { servicePublicKeys } from "@repo/service-token/public-keys";
import { kmsEnv } from "@repo/service-token/kms-env";
import { serviceSigningJwkEnv } from "@repo/service-token/signing-jwk";
import { ipAddress } from "@/lib/node-schemas";
import { parseNodeTokenJwks } from "@/lib/node-token-jwks";

/** One ingest address: what the phone app or the OBS plugin connects to. */
const liveIngestEndpointSchema = z.object({
  // Only the name or address: the phone and the plugin get the port on its own.
  host: z.string().trim().pipe(z.union([z.hostname().max(253), ipAddress])),
  port: z.number().int().min(1).max(65535),
});
export type LiveIngestEndpoint = z.infer<typeof liveIngestEndpointSchema>;

/** The delay a StreamWizard Live session can have, in ms. The phone and the ingest node refuse one outside it. */
export const LIVE_LATENCY_MS_MIN = 800;
export const LIVE_SESSION_LATENCY_MS_MAX = 10_000;
/** The highest LIVE_LATENCY_MS: an app that sends no latency_ms refuses an answer above it. */
const LIVE_LATENCY_MS_MAX = 5000;

/**
 * How long a phone's or plugin's session can last, in seconds. An ingest node
 * cuts off an end further ahead than a day, and forgets used session ids after
 * a day.
 */
const LIVE_SESSION_LIFETIME_S_MIN = 60;
const LIVE_SESSION_LIFETIME_S_MAX = 86_400;

/** The most addresses the OBS plugin takes in one answer (crates/plugin-auth). */
const PLUGIN_INGEST_ENDPOINTS_MAX = 8;

/** An optional JSON array of at most `max` {"host","port"}. Unset, blank or [] is an empty list. */
function ingestEndpointList(max = 32) {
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
      const parsed = z.array(liveIngestEndpointSchema).max(max).safeParse(json);
      if (!parsed.success) {
        ctx.addIssue({ code: "custom", message: `must be a JSON array of at most ${max} {"host": string, "port": 1-65535}` });
        return z.NEVER;
      }
      return parsed.data;
    });
}

/** An optional whole number of `unit` in min..max. Unset or blank is `fallback`; one outside the range is refused, not adjusted. */
function wholeNumberInRange(min: number, max: number, fallback: number, unit: string) {
  return z
    .string()
    .optional()
    .transform((raw, ctx) => {
      const value = raw?.trim();
      if (!value) return fallback;
      const n = /^\d{1,5}$/.test(value) ? Number(value) : Number.NaN;
      if (!(n >= min && n <= max)) {
        ctx.addIssue({ code: "custom", message: `must be a whole number of ${unit}, ${min}-${max}` });
        return z.NEVER;
      }
      return n;
    });
}

/** An optional version x.y.z. Unset or blank is no minimum. */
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
  // Token key rotation (@repo/supabase/crypto): extra keys as id:hex pairs, and the id new writes use.
  TOKEN_ENCRYPTION_KEYS: z.string().min(1).optional(),
  TOKEN_ENCRYPTION_KEY_ID: z.string().regex(/^[A-Za-z0-9_-]{1,32}$/).optional(),

  // Twitch
  TWITCH_CLIENT_ID: z.string().min(1),
  TWITCH_CLIENT_SECRET: z.string().min(1),
  TWITCH_WEBHOOK_SECRET: z.string().min(1),
  // The conduit streamwizard-bot reads. With it, missing EventSub subscriptions
  // of a channel are created again (modules/eventsub/channel-subscriptions.ts).
  TWITCH_CONDUIT_ID: z.string().min(1).optional(),

  // Public URL returned to nodes during /claim so they know where to send requests
  STREAMWIZARD_API_URL: z.string().url(),

  // S3 BUCKET OBS
  OBS_S3_ACCESS_KEY: z.string().min(1),
  OBS_S3_BUCKET: z.string().min(1),
  OBS_S3_ENDPOINT: z.url(),
  OBS_S3_REGION: z.string().min(1),
  OBS_S3_SECRET_KEY: z.string().min(1),
  // Turns on the daily sweep that deletes instance folders this environment's
  // database has no obs_instances row for (modules/obs-nodes/storage-sweeper.ts).
  // Off unless "true". Set it per deployment, never in a config environments
  // share, and only where no other environment stores instances in the bucket.
  OBS_STORAGE_SWEEP_ENABLED: z.enum(["true", "false"]).optional(),

  // Tailscale OAuth client, scoped to auth_keys for tag:ingest-node and
  // tag:obs-node. Used by /api/ingest-nodes/claim and /api/obs-nodes/claim (via
  // lib/tailscale.ts) to mint a fresh, single-use, tagged auth key per node
  // instead of requiring an admin to paste one in by hand.
  TAILSCALE_OAUTH_CLIENT_ID: z.string().min(1),
  TAILSCALE_OAUTH_CLIENT_SECRET: z.string().min(1),

  // Sentry. All apps of an environment read one Doppler config, so the DSN has
  // the app's name in it; SENTRY_DSN is for the dev configs, which are per app.
  SENTRY_DSN_REST_API: z.string().url().optional(),
  SENTRY_DSN: z.string().url().optional(),
  SENTRY_RELEASE: z.string().optional(),

  // PostHog (server-side capture; analytics silently off when unset)
  POSTHOG_KEY: z.string().min(1).optional(),
  POSTHOG_HOST: z.string().url().optional(),
  // Comma-separated account ids that objected; nothing is sent for them.
  POSTHOG_OPT_OUT_USER_IDS: z.string().optional(),
  // Shared secret PostHog's webhook destination sends with email unsubscribes;
  // the receiver answers 404 while it is unset.
  POSTHOG_WEBHOOK_SECRET: z.string().min(16).optional(),
  // Turns on the job that deletes permanently banned accounts after 90 days
  // (jobs/banned-accounts.ts). Off unless "true". Set it on the deployment
  // itself, never in a config environments share.
  BANNED_ACCOUNT_DELETION_ENABLED: z.enum(["true", "false"]).optional(),
  // Turns on the job that warns and then deletes accounts without activity for
  // 24 months (jobs/inactive-accounts.ts). Off unless "true". Set it on the
  // deployment itself, never in a config environments share.
  INACTIVE_ACCOUNT_DELETION_ENABLED: z.enum(["true", "false"]).optional(),
  // PostHog's REST API (@repo/posthog/messaging), for the emails to an inactive
  // account and after a Twitch disconnect. The key needs
  // transactional_email:write. Without the project id and key the
  // inactive-accounts and twitch-disconnects jobs stay off: nobody is deleted
  // without being warned first.
  POSTHOG_PROJECT_ID: z.string().regex(/^\d+$/).optional(),
  POSTHOG_MESSAGING_API_KEY: z.string().min(1).optional(),
  // Reads the totals per blog post and guide (modules/cms/content-stats). A
  // personal API key with only the query:read scope; without it and the
  // project id that job stays off.
  POSTHOG_READ_API_KEY: z.string().min(1).optional(),
  // Deletes profiles nobody used for 12 months (modules/analytics-retention).
  // A personal API key with the query:read and person:write scopes. Turns the
  // job on by itself, so set it on the deployment, never in a config
  // environments share.
  POSTHOG_DELETE_API_KEY: z.string().min(1).optional(),
  POSTHOG_API_HOST: z.url().default("https://eu.posthog.com"),
  // The dashboard, for the sign-in link in those emails.
  WEB_APP_URL: z.url().default("https://streamwizard.org"),

  // Shared CDN bucket, for removing a user's files with their account.
  // Optional: without all four the account is still deleted and the skipped
  // purge is reported.
  R2_ACCOUNT_ID: z.string().min(1).optional(),
  R2_ACCESS_KEY_ID: z.string().min(1).optional(),
  R2_SECRET_ACCESS_KEY: z.string().min(1).optional(),
  R2_ASSETS_BUCKET: z.string().min(1).optional(),

  // InfluxDB — one org per environment, buckets are fixed in @repo/metrics.
  // INFLUXDB_TOKEN is rest-api's own token and stays in this process. The
  // node tokens are each write-only on one bucket (obs-nodes / ingest-nodes)
  // and are relayed to nodes of that kind in the /claim response, so they can
  // report host + instance metrics without a manual .env edit per node.
  // Optional: a claim still succeeds without a node token, it just leaves the
  // metrics settings out of the response (lib/node-influx.ts), same as
  // install.sh already tolerates a missing tailscale_authkey.
  INFLUXDB_URL: z.string().url().optional(),
  INFLUXDB_ORG: z.string().optional(),
  INFLUXDB_TOKEN: z.string().optional(),
  INFLUXDB_OBS_NODE_TOKEN: z.string().optional(),
  INFLUXDB_INGEST_NODE_TOKEN: z.string().optional(),

  // ws-server: broadcasts, revokes and the ingest session registry, each
  // signed with WS_SERVICE_SIGNING_JWK (@repo/service-token).
  WS_SERVER_URL: z.string().optional(),
  // Ed25519 private JWK this service signs its ws-server tokens with
  // (@repo/service-token reads it). Secret. Required in production; elsewhere
  // ws-server calls are skipped without it.
  WS_SERVICE_SIGNING_JWK: serviceSigningJwkEnv(process.env.APP_ENV || process.env.NODE_ENV, process.env.KMS_KEY_ID),
  // The same key in Infisical KMS, in place of the private JWK. Used once
  // WS_SERVICE_SIGNING_JWK is gone (@repo/service-token README).
  ...kmsEnv(process.env.KMS_KEY_ID),
  // The ws-server address ingest nodes dial (POST /api/ingest-nodes/me/ws-token).
  // Only needed when it differs from WS_SERVER_URL, e.g. rest-api reaches
  // ws-server on an internal address the nodes can't, or a local Docker node
  // needs host.docker.internal instead of localhost.
  WS_SERVER_NODE_URL: z.string().optional(),

  // The workflow engine's Redis: stream.online / stream.offline start the
  // streamer's "I go live" / "I go offline" workflows (@repo/workflow-intake).
  // Unset: no workflows start from here, everything else runs as before.
  REDIS_URL: z.url({ protocol: /^rediss?$/ }).optional(),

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
  // SHA-256 fingerprint of the backup server's own certificate. Only that
  // certificate is accepted then. Unset: the normal certificate checks.
  PBS_FINGERPRINT: certificateFingerprintSchema.optional(),
  // JSON array of {name, url, tokenId, tokenSecret, node?, fingerprint?}, one per PVE host
  // (PVEAuditor tokens). Parsed in modules/backups/config.ts.
  PVE_HOSTS: z.string().optional(),
  // Backups run once a day and webhooks report each run (plus a poll a
  // minute later), so the scheduled poll is only the safety net: every 6 h.
  // "Poll now" on /backups forces one.
  BACKUP_POLL_SECONDS: z.coerce.number().int().min(60).default(6 * 60 * 60),
  // Shared secret the Proxmox webhook targets send in X-Proxmox-Webhook-Token
  // (stored as a notification secret on each host). Unset = receiver off.
  BACKUP_WEBHOOK_SECRET: z.string().min(32).optional(),

  // Public keys of the services that may call /internal/* (web-admin for
  // /internal/backups, obs-auto-switcher for /internal/auto-switcher) as a
  // JWKS (@repo/service-token, audience rest-api). Not secret. Without it
  // /internal/auto-switcher answers 404; without this and
  // REST_API_INTERNAL_SECRET so does /internal/backups.
  REST_API_SERVICE_JWKS: serviceJwksJson("REST_API_SERVICE_JWKS").optional(),
  // The public keys of all our services in one line, `<service>.<key>,...`, the
  // same in every app. Counts next to REST_API_SERVICE_JWKS, and takes its place. Not secret.
  // OBS nodes get the keys of the apps that sign node tokens from it too.
  SERVICE_PUBLIC_KEYS: servicePublicKeys.optional(),
  // Old bearer secret for /internal/*. Still accepted next to service tokens
  // until web-admin has moved over (SW-494), then removed.
  REST_API_INTERNAL_SECRET: z.string().min(32).optional(),

  // Blog and guides (modules/cms/scheduler.ts). NEXT_PUBLIC_BASE_URL is
  // web-streamwizard's origin: the publish checks recognise full links to our
  // own posts by it, and the scheduler POSTs {url}/api/revalidate with
  // the secret it shares with web-streamwizard and web-admin. Optional and
  // paired: without both, scheduled posts still go live on time and the
  // site catches up within the hour.
  NEXT_PUBLIC_BASE_URL: z.string().url().optional(),
  CMS_REVALIDATE_SECRET: z.string().min(32).optional(),

  // StreamWizard's own YouTube channel stats (modules/social-stats). An
  // OAuth client from the company Google Cloud project, plus a refresh token
  // the channel owner created once with the scopes youtube.readonly and
  // yt-analytics.readonly. Optional and paired: without all three the
  // social stats sync stays off. All three are secrets.
  YOUTUBE_CLIENT_ID: z.string().min(1).optional(),
  YOUTUBE_CLIENT_SECRET: z.string().min(1).optional(),
  YOUTUBE_REFRESH_TOKEN: z.string().min(1).optional(),

  // StreamWizard Live: what the phone app and the OBS plugin get when they open
  // a session (modules/live-sessions, modules/obs-plugin). All optional, none
  // secret. Unset or empty is the default; a value that doesn't fit stops the
  // start. The table is in README.md.
  //
  // Where the phone sends its stream, for as long as no ingest node in the
  // database takes new ones. Without either, opening a session answers 503.
  LIVE_INGEST_ENDPOINTS: ingestEndpointList(),
  // The delay of a session whose app sends no latency_ms.
  LIVE_LATENCY_MS: wholeNumberInRange(LIVE_LATENCY_MS_MIN, LIVE_LATENCY_MS_MAX, 2000, "milliseconds"),
  // The highest delay a session gets, also when it grows by itself: an app that
  // asks for more gets this. 5000 suits every ingest node; go up to 10000 only
  // when all of them take it.
  LIVE_MAX_LATENCY_MS: wholeNumberInRange(LIVE_LATENCY_MS_MIN, LIVE_SESSION_LATENCY_MS_MAX, 5000, "milliseconds"),
  // How long a session lasts after it was opened or renewed.
  LIVE_SESSION_LIFETIME_S: wholeNumberInRange(LIVE_SESSION_LIFETIME_S_MIN, LIVE_SESSION_LIFETIME_S_MAX, 86_400, "seconds"),
  // The same three for the OBS plugin, which connects to another port of the
  // node. Its delay is lower: node to OBS is one steady connection.
  LIVE_PLUGIN_INGEST_ENDPOINTS: ingestEndpointList(PLUGIN_INGEST_ENDPOINTS_MAX),
  LIVE_PLUGIN_LATENCY_MS: wholeNumberInRange(100, 2000, 300, "milliseconds"),
  LIVE_PLUGIN_SESSION_LIFETIME_S: wholeNumberInRange(LIVE_SESSION_LIFETIME_S_MIN, LIVE_SESSION_LIFETIME_S_MAX, 86_400, "seconds"),
  // The oldest Android app and OBS plugin that may open a session. An older one
  // gets 426 "please update" (modules/live-sessions/client-version.ts).
  LIVE_MIN_APP_VERSION: minimumVersion(),
  LIVE_PLUGIN_MIN_VERSION: minimumVersion(),

  // rest-api's own private node-token key (@repo/node-token, one per signer;
  // see its README). Account deletion signs instances:delete tokens with it to destroy
  // the user's Cloud OBS instances on their nodes; the StreamWizard Live app's
  // Cloud OBS signs instances:control (start) and obs:command. Secret; it never
  // goes to a node (GET /api/obs-nodes/me sends only NODE_TOKEN_PUBLIC_JWKS).
  // Optional: without it the storage sweep removes what deletion leaves behind,
  // where OBS_STORAGE_SWEEP_ENABLED turns that on, and the app can't start or
  // steer Cloud OBS.
  NODE_TOKEN_SIGNING_JWK: z.string().min(1).optional(),

  // Public halves of the node-token keys (@repo/node-token) as a JWKS,
  // {"keys":[...]}, one key per signer, named in its svc. Sent to OBS nodes in
  // GET /api/obs-nodes/me so they can verify the 60-second tokens our apps
  // sign for them. Not a secret, and one value per environment, not per node.
  // A signer may have two keys during a rotation. A key without svc works for
  // now and logs a warning at boot. A private key here is refused at boot so
  // it can never reach a node. Optional: without it /me sends null.
  NODE_TOKEN_PUBLIC_JWKS: z
    .string()
    .optional()
    .transform((raw, ctx) => {
      if (!raw) return null;
      const jwks = parseNodeTokenJwks(raw);
      if (!jwks) {
        ctx.addIssue({ code: "custom", message: "must be a JWKS of Ed25519 public keys, each with its own kid and no unknown svc" });
        return z.NEVER;
      }
      return jwks;
    }),
}).refine((env) => env.LIVE_LATENCY_MS <= env.LIVE_MAX_LATENCY_MS, {
  message: "LIVE_LATENCY_MS must be at most LIVE_MAX_LATENCY_MS",
  path: ["LIVE_LATENCY_MS"],
});

export type Env = z.infer<typeof envSchema>;
