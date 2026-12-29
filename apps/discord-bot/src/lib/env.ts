import { z } from "zod";
import { serviceJwksJson } from "@repo/service-token/jwks";
import { kmsEnv } from "@repo/service-token/kms-env";
import { servicePublicKeys } from "@repo/service-token/public-keys";
import { serviceSigningJwkEnv } from "@repo/service-token/signing-jwk";

const schema = z.object({
  NODE_ENV: z.enum(["development", "staging", "production"]).default("development"),
  // Read by @repo/sentry (and @repo/posthog/server) as the environment name,
  // before NODE_ENV. Usually unset on the Bun services.
  APP_ENV: z.string().optional(),

  // Supabase
  SUPABASE_URL: z.string().url(),
  SUPABASE_SECRET_KEY: z.string().min(1),

  // Discord
  DISCORD_BOT_TOKEN: z.string().min(1),
  DISCORD_CLIENT_ID: z.string().min(1),
  // StreamWizard's own server. Every other one belongs to a streamer who added
  // the bot, or to nobody (modules/servers/access.ts). The bot doesn't start
  // without it in production; the scripts do.
  DISCORD_GUILD_ID: z.string().min(1).optional(),

  // Internal HTTP server for our dashboards (cache refresh, panel re-post, test
  // welcome). They call it with 60-second service tokens
  // (@repo/service-token, audience discord-bot); this is the public key set
  // they're checked against. Not secret. Without it (and without the old
  // secret below) the server only answers /health, for the container
  // healthcheck; never expose the port publicly — the dashboards reach it over
  // the internal network.
  DISCORD_BOT_SERVICE_JWKS: serviceJwksJson("DISCORD_BOT_SERVICE_JWKS").optional(),
  // The public keys of all our services in one line, `<service>.<key>,...`, the
  // same in every app. Counts next to DISCORD_BOT_SERVICE_JWKS, and takes its place. Not secret.
  SERVICE_PUBLIC_KEYS: servicePublicKeys.optional(),
  // Old bearer secret, still accepted next to service tokens until web-admin
  // has moved over (SW-494), then removed.
  DISCORD_BOT_INTERNAL_SECRET: z.string().min(16).optional(),
  DISCORD_BOT_INTERNAL_PORT: z.coerce.number().int().positive().default(3010),

  // ws-server: tells a streamer's open dashboard that a channel or role in their
  // server changed. Without the address nothing is sent, and the dashboard still
  // looks when they come back to its tab.
  WS_SERVER_URL: z.url({ protocol: /^(wss?|https?)$/ }).optional(),
  // Ed25519 private JWK with svc "discord-bot" (@repo/service-token reads it).
  // Secret. Never required, also not in production: only the line above needs it.
  WS_SERVICE_SIGNING_JWK: serviceSigningJwkEnv(undefined),
  // The same key in Infisical KMS, in place of the private JWK.
  ...kmsEnv(process.env.KMS_KEY_ID),

  // Workflows: the engine's Redis (BullMQ). Unset: nothing that happens in a
  // streamer's server starts a workflow.
  REDIS_URL: z.url({ protocol: /^rediss?$/ }).optional(),

  // Chat commands ask Twitch things: the title, who follows, who is a VIP. That
  // takes our Twitch app and the key the streamers' Twitch logins are encrypted
  // with (@repo/twitch-api and @repo/supabase read them). Without all three
  // there are no chat commands in Discord.
  TWITCH_CLIENT_ID: z.string().min(1).optional(),
  TWITCH_CLIENT_SECRET: z.string().min(1).optional(),
  TOKEN_ENCRYPTION_KEY: z.string().min(1).optional(),

  // Ticket transcripts copy small images here (shared CDN bucket). Without all
  // of them transcripts still save, with attachment metadata only.
  R2_ACCOUNT_ID: z.string().min(1).optional(),
  R2_ACCESS_KEY_ID: z.string().min(1).optional(),
  R2_SECRET_ACCESS_KEY: z.string().min(1).optional(),
  R2_ASSETS_BUCKET: z.string().min(1).optional(),
  NEXT_PUBLIC_CDN_URL: z.string().url().optional(),

  // Required: link buttons are built from it, and an undefined base makes
  // discord.js reject the button URL at runtime.
  NEXT_PUBLIC_BASE_URL: z.string().url(),

  // web-admin, for ticket links in the log channel. Optional: without it the
  // ticket embeds mention the channel instead.
  WEB_ADMIN_URL: z.string().url().optional(),

  // InfluxDB (@repo/metrics reads them): the connection to Discord and how the
  // commands do. Without all three nothing is written.
  INFLUXDB_URL: z.url().optional(),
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
});

export const env = schema.parse(process.env);
