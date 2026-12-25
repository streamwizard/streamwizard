import { z } from "zod"
import { kmsEnv } from "@repo/service-token/kms-env"
import { serviceSigningJwkEnv } from "@repo/service-token/signing-jwk"

const schema = z.object({
  NODE_ENV: z.enum(["development", "staging", "production"]).default("development"),
  // Read by @repo/sentry (and @repo/posthog/server) as the environment name,
  // before NODE_ENV. Usually unset on the Bun services.
  APP_ENV: z.string().optional(),
  // /health (docker healthcheck).
  PORT: z.coerce.number().int().positive().default(8030),

  // Supabase
  SUPABASE_URL: z.string().url(),
  SUPABASE_SECRET_KEY: z.string().min(1),
  TOKEN_ENCRYPTION_KEY: z.string().min(1),
  // Token key rotation (@repo/supabase/crypto): extra keys as id:hex pairs, and the id new writes use.
  TOKEN_ENCRYPTION_KEYS: z.string().min(1).optional(),
  TOKEN_ENCRYPTION_KEY_ID: z.string().regex(/^[A-Za-z0-9_-]{1,32}$/).optional(),

  // Twitch
  TWITCH_CLIENT_ID: z.string().min(1),
  TWITCH_CLIENT_SECRET: z.string().min(1),
  TWITCH_WEBHOOK_SECRET: z.string().min(1),
  TWITCH_CONDUIT_ID: z.string().min(1),
  /** Shards the conduit should have. The bot grows the conduit to this, never shrinks it. */
  EVENTSUB_SHARD_COUNT: z.coerce.number().int().min(1).max(20_000).default(1),
  /** Which shards this process runs ("0-9", "0,2,4"); unset runs all of them. For splitting across processes. */
  EVENTSUB_SHARD_IDS: z.string().optional(),

  // Internal
  WS_SERVER_URL: z.string().url(),
  // Ed25519 private JWK this service signs its ws-server tokens with
  // (@repo/service-token reads it). Secret. Required in production; elsewhere
  // the bot runs without it, but no live event reaches an overlay.
  WS_SERVICE_SIGNING_JWK: serviceSigningJwkEnv(process.env.APP_ENV || process.env.NODE_ENV, process.env.KMS_KEY_ID),
  // The same key in Infisical KMS, in place of the private JWK. Used once
  // WS_SERVICE_SIGNING_JWK is gone (@repo/service-token README).
  ...kmsEnv(process.env.KMS_KEY_ID),

  // Workflows: the engine's Redis (BullMQ). Unset: no events go to workflows.
  REDIS_URL: z.url({ protocol: /^rediss?$/ }).optional(),

  // InfluxDB (@repo/metrics). Metrics are off unless all three are set.
  INFLUXDB_URL: z.string().url().optional(),
  INFLUXDB_TOKEN: z.string().min(1).optional(),
  INFLUXDB_ORG: z.string().min(1).optional(),

  // Sentry
  SENTRY_DSN: z.string().url().optional(),
  SENTRY_RELEASE: z.string().optional(),

  // PostHog (server-side capture; analytics silently off when unset)
  POSTHOG_KEY: z.string().min(1).optional(),
  POSTHOG_HOST: z.string().url().optional(),
  // Comma-separated account ids that objected; nothing is sent for them.
  POSTHOG_OPT_OUT_USER_IDS: z.string().optional(),
})

export const env = schema.parse(process.env)
