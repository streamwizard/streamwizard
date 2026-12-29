import { kmsEnv } from "@repo/service-token/kms-env"
import { serviceSigningJwkEnv } from "@repo/service-token/signing-jwk"
import { z } from "zod"

const schema = z.object({
  NODE_ENV: z.enum(["development", "staging", "production"]).default("development"),
  // Read by @repo/sentry as the environment name, before NODE_ENV. Usually unset.
  APP_ENV: z.string().optional(),
  // HTTP server (/health).
  PORT: z.coerce.number().int().positive().default(8040),

  // Redis for BullMQ. Must run with appendonly yes and maxmemory-policy
  // noeviction (see infra/workflow-engine/docker-compose.yml), or delays and retries get lost.
  // redis://:password@host:6379
  REDIS_URL: z.url({ protocol: /^rediss?$/ }),

  // Supabase (service role: definitions, run history, step log, limits)
  SUPABASE_URL: z.url(),
  SUPABASE_SECRET_KEY: z.string().min(1),
  // @repo/twitch-api decrypts the streamers' Twitch tokens with it.
  TOKEN_ENCRYPTION_KEY: z.string().min(1),
  // Token key rotation (@repo/supabase/crypto): extra keys as id:hex pairs, and the id new writes use.
  TOKEN_ENCRYPTION_KEYS: z.string().min(1).optional(),
  TOKEN_ENCRYPTION_KEY_ID: z.string().regex(/^[A-Za-z0-9_-]{1,32}$/).optional(),

  // Twitch app credentials (@repo/twitch-api: chat, shoutouts, announcements, markers)
  TWITCH_CLIENT_ID: z.string().min(1),
  TWITCH_CLIENT_SECRET: z.string().min(1),

  // The Discord bot's token (@repo/discord-api reads it): posting, roles, threads
  // and events in the streamers' own Discord servers. Without it those steps
  // fail with a sentence that says so, and everything else works.
  DISCORD_BOT_TOKEN: z.string().min(1).optional(),

  // ws-server: overlay commands and Try it progress go out through
  // /internal/broadcast; Try it requests and "workflow changed" pushes come in
  // on a consumer socket. Without both, overlay steps are skipped and Try it is off;
  // production doesn't start without the key.
  WS_SERVER_URL: z.url({ protocol: /^(wss?|https?)$/ }).optional(),
  // Ed25519 private JWK with svc "workflow-engine" (@repo/service-token reads it). Secret.
  WS_SERVICE_SIGNING_JWK: serviceSigningJwkEnv(process.env.APP_ENV || process.env.NODE_ENV, process.env.KMS_KEY_ID),
  // The same key in Infisical KMS, in place of the private JWK. Used once
  // WS_SERVICE_SIGNING_JWK is gone (@repo/service-token README).
  ...kmsEnv(process.env.KMS_KEY_ID),

  // The media CDN (R2) the dashboard's media library serves from. Set: a
  // workflow's pictures must be the owner's own files there, or it won't run.
  ASSET_CDN_URL: z.url({ protocol: /^https$/ }).optional(),
  // The older name, as the dashboard falls back to: only for the link of a photo of the stream.
  NEXT_PUBLIC_CDN_URL: z.url().optional(),

  // Jobs one worker process runs at once, per queue.
  WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(200).default(20),

  // InfluxDB (@repo/metrics). Metrics are off unless all three are set.
  INFLUXDB_URL: z.url().optional(),
  INFLUXDB_TOKEN: z.string().min(1).optional(),
  INFLUXDB_ORG: z.string().min(1).optional(),

  // PostHog (@repo/posthog reads these): how often workflows run. Off without a key.
  POSTHOG_KEY: z.string().min(1).optional(),
  POSTHOG_HOST: z.url().optional(),
  // Comma-separated account ids that objected; nothing is sent for them.
  POSTHOG_OPT_OUT_USER_IDS: z.string().optional(),

  // Sentry (read by src/sentry.ts before this file loads; listed so a typo fails at boot)
  SENTRY_DSN: z.url().optional(),
  SENTRY_DSN_WORKFLOW_ENGINE: z.url().optional(),
  SENTRY_RELEASE: z.string().optional(),
})

export const env = schema.parse(process.env)
