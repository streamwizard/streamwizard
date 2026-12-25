import { createEnv } from "@t3-oss/env-nextjs"
import { z } from "zod"
import { kmsEnv } from "@repo/service-token/kms-env"
import { serviceSigningJwkEnv } from "@repo/service-token/signing-jwk"
import { serverActionsKeySchema } from "@repo/schemas/server-actions-key"

// Derive NEXT_PUBLIC_ vars from their non-prefixed Doppler counterparts so they
// exist in process.env before createEnv validates them. The next.config.ts env:
// block does the same derivation to bake them into the client bundle at build time.
//
// Assigned through this helper because `process.env.X = undefined` stores the
// *string* "undefined" -- a truthy non-URL value that fails validation even for
// optional vars (dev configs set no SENTRY_DSN). Leave those unset instead.
function deriveEnv(key: string, ...sources: (string | undefined)[]) {
  const value = sources.find((v) => v !== undefined && v !== "");
  if (value !== undefined) process.env[key] = value;
}

deriveEnv("NEXT_PUBLIC_SUPABASE_URL", process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_URL);
deriveEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY, process.env.SUPABASE_PUBLIC_KEY);
deriveEnv("NEXT_PUBLIC_WS_SERVER_URL", process.env.NEXT_PUBLIC_WS_SERVER_URL, process.env.WS_SERVER_URL);
deriveEnv("NEXT_PUBLIC_SENTRY_DSN", process.env.NEXT_PUBLIC_SENTRY_DSN, process.env.SENTRY_DSN_WEB_OVERLAY, process.env.SENTRY_DSN);
// User media-library assets share the static-CDN bucket; falls back to the CDN URL.
deriveEnv(
  "NEXT_PUBLIC_ASSET_CDN_URL",
  process.env.NEXT_PUBLIC_ASSET_CDN_URL,
  process.env.ASSET_CDN_URL,
  process.env.NEXT_PUBLIC_CDN_URL,
);

export const env = createEnv({
  skipValidation: !!process.env.SKIP_ENV_VALIDATION,
  emptyStringAsUndefined: true,
  // Readable on the server and in the browser.
  shared: {
    NODE_ENV: z.enum(["development", "staging", "production"]).default("development"),
    // Doppler's NODE_ENV, baked in by next.config.ts at build time: the
    // standalone server forces NODE_ENV=production, so this is the real
    // environment name. @repo/sentry and @repo/posthog/server read it too.
    APP_ENV: z.enum(["development", "staging", "production"]).optional(),
  },
  server: {
    SUPABASE_URL: z.string().url(),
    SUPABASE_PUBLIC_KEY: z.string().min(1),
    SUPABASE_SECRET_KEY: z.string().min(1),
    TOKEN_ENCRYPTION_KEY: z.string().min(1),
    // Token key rotation (@repo/supabase/crypto): extra keys as id:hex pairs, and the id new writes use.
    TOKEN_ENCRYPTION_KEYS: z.string().min(1).optional(),
    TOKEN_ENCRYPTION_KEY_ID: z.string().regex(/^[A-Za-z0-9_-]{1,32}$/).optional(),
    TWITCH_CLIENT_ID: z.string().min(1),
    TWITCH_CLIENT_SECRET: z.string().min(1),
    WS_SERVER_URL: z.string(),
    STREAMWIZARD_API_URL: z.string().url(),
    SENTRY_DSN: z.string().url().optional(),
    SENTRY_RELEASE: z.string().optional(),
    // Next reads this itself, at build and at runtime. The same key in every
    // build keeps server action ids the same, so a tab opened before a deploy
    // can still save after it. Secret, one per app and environment.
    NEXT_SERVER_ACTIONS_ENCRYPTION_KEY: serverActionsKeySchema.optional(),
    // Usage telemetry (overlay loaded / heartbeat). Silently off when unset.
    POSTHOG_KEY: z.string().min(1).optional(),
    POSTHOG_HOST: z.string().url().optional(),
    // Comma-separated account ids that objected; nothing is sent for them.
    POSTHOG_OPT_OUT_USER_IDS: z.string().optional(),
    // Ed25519 private JWK this app signs its ws-server broadcasts with
    // (@repo/service-token reads it). Secret. Required in production;
    // elsewhere broadcasts are skipped without it.
    WS_SERVICE_SIGNING_JWK: serviceSigningJwkEnv(process.env.APP_ENV || process.env.NODE_ENV, process.env.KMS_KEY_ID),
    // The same key in Infisical KMS, in place of the private JWK. Used once
    // WS_SERVICE_SIGNING_JWK is gone (@repo/service-token README).
    ...kmsEnv(process.env.KMS_KEY_ID),
    // Comma-separated extra hosts allowed to reach the dev server and its HMR
    // websocket (next.config.ts allowedDevOrigins), e.g. a LAN address for
    // testing from another device. Dev only; 127.0.0.1 is always allowed.
    DEV_ALLOWED_ORIGINS: z.string().optional(),
  },
  client: {
    NEXT_PUBLIC_SUPABASE_URL: z.string().url(),
    NEXT_PUBLIC_SUPABASE_ANON_KEY: z.string().min(1),
    NEXT_PUBLIC_WS_SERVER_URL: z.string(),
    NEXT_PUBLIC_BASE_URL: z.string().url(),
    NEXT_PUBLIC_OVERLAY_URL: z.string().url(),
    NEXT_PUBLIC_SENTRY_DSN: z.string().url().optional(),
    NEXT_PUBLIC_ASSET_CDN_URL: z.string().url().optional(),
  },
  runtimeEnv: {
    NODE_ENV: process.env.NODE_ENV,
    APP_ENV: process.env.APP_ENV,
    SUPABASE_URL: process.env.SUPABASE_URL,
    SUPABASE_PUBLIC_KEY: process.env.SUPABASE_PUBLIC_KEY,
    SUPABASE_SECRET_KEY: process.env.SUPABASE_SECRET_KEY,
    TOKEN_ENCRYPTION_KEY: process.env.TOKEN_ENCRYPTION_KEY,
    TOKEN_ENCRYPTION_KEYS: process.env.TOKEN_ENCRYPTION_KEYS,
    TOKEN_ENCRYPTION_KEY_ID: process.env.TOKEN_ENCRYPTION_KEY_ID,
    TWITCH_CLIENT_ID: process.env.TWITCH_CLIENT_ID,
    TWITCH_CLIENT_SECRET: process.env.TWITCH_CLIENT_SECRET,
    WS_SERVER_URL: process.env.WS_SERVER_URL,
    STREAMWIZARD_API_URL: process.env.STREAMWIZARD_API_URL,
    SENTRY_DSN: process.env.SENTRY_DSN,
    SENTRY_RELEASE: process.env.SENTRY_RELEASE,
    NEXT_SERVER_ACTIONS_ENCRYPTION_KEY: process.env.NEXT_SERVER_ACTIONS_ENCRYPTION_KEY,
    POSTHOG_KEY: process.env.POSTHOG_KEY,
    POSTHOG_HOST: process.env.POSTHOG_HOST,
    POSTHOG_OPT_OUT_USER_IDS: process.env.POSTHOG_OPT_OUT_USER_IDS,
    WS_SERVICE_SIGNING_JWK: process.env.WS_SERVICE_SIGNING_JWK,
    INFISICAL_KMS_URL: process.env.INFISICAL_KMS_URL,
    KMS_KEY_ID: process.env.KMS_KEY_ID,
    KMS_CLIENT_ID: process.env.KMS_CLIENT_ID,
    KMS_CLIENT_SECRET: process.env.KMS_CLIENT_SECRET,
    DEV_ALLOWED_ORIGINS: process.env.DEV_ALLOWED_ORIGINS,
    // Derived in next.config.ts env: block from their non-prefixed Doppler counterparts
    NEXT_PUBLIC_SUPABASE_URL: process.env.NEXT_PUBLIC_SUPABASE_URL,
    NEXT_PUBLIC_SUPABASE_ANON_KEY: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
    NEXT_PUBLIC_WS_SERVER_URL: process.env.NEXT_PUBLIC_WS_SERVER_URL,
    NEXT_PUBLIC_BASE_URL: process.env.NEXT_PUBLIC_BASE_URL,
    NEXT_PUBLIC_OVERLAY_URL: process.env.NEXT_PUBLIC_OVERLAY_URL,
    NEXT_PUBLIC_SENTRY_DSN: process.env.NEXT_PUBLIC_SENTRY_DSN,
    NEXT_PUBLIC_ASSET_CDN_URL: process.env.NEXT_PUBLIC_ASSET_CDN_URL,
  },
})
