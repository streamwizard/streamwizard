/** Nothing listens on this address. */
export const NOWHERE = "http://127.0.0.1:9";

/** What the env schema asks for, for a test that runs the whole app in its own process. */
export const FIXTURE_ENV = {
  NODE_ENV: "development",
  TWITCH_WEBHOOK_SECRET: "test-webhook-secret",
  SUPABASE_URL: NOWHERE,
  STREAMWIZARD_API_URL: NOWHERE,
  OBS_S3_ENDPOINT: NOWHERE,
  ...Object.fromEntries(
    [
      "SUPABASE_PUBLIC_KEY",
      "SUPABASE_SECRET_KEY",
      "TOKEN_ENCRYPTION_KEY",
      "TWITCH_CLIENT_ID",
      "TWITCH_CLIENT_SECRET",
      "OBS_S3_ACCESS_KEY",
      "OBS_S3_BUCKET",
      "OBS_S3_REGION",
      "OBS_S3_SECRET_KEY",
      "TAILSCALE_OAUTH_CLIENT_ID",
      "TAILSCALE_OAUTH_CLIENT_SECRET",
    ].map((name) => [name, "test"]),
  ),
};
