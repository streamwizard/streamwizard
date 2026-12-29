// A stand-in for the Doppler API, for the images that still start with Doppler
// (app-images-check.yml), and for Infisical in up.test.sh: every config gets the same
// made-up settings, enough for each app to start against the local Supabase, and
// its own signing key.
// Outside services (Twitch, Discord, storage) refuse them, which an app has to
// survive anyway.
//
//   SUPABASE_KEYS="$(supabase status -o json)" bun doppler-stand-in.ts <port>
import { generateKeyPairSync, randomBytes } from "node:crypto";

const { PUBLISHABLE_KEY, SECRET_KEY } = JSON.parse(process.env.SUPABASE_KEYS ?? "{}") as Record<string, string>;
if (!PUBLISHABLE_KEY || !SECRET_KEY) throw new Error("SUPABASE_KEYS holds no PUBLISHABLE_KEY and SECRET_KEY");

// The keys the apps sign their service tokens with, by Doppler config. The web apps
// don't start without one, and what a key may do depends on whose it is. Another
// config, or a token without one, gets the web app's.
const newKey = (svc: string) => ({
  ...generateKeyPairSync("ed25519").privateKey.export({ format: "jwk" }),
  kid: `stand-in-${svc}`,
  alg: "EdDSA",
  svc,
});
const webKey = newKey("web-streamwizard");
const signingKeys: Record<string, typeof webKey> = {
  dev_web_streamwizard: webKey,
  dev_web_overlay: newKey("web-overlay"),
  dev_web_admin: newKey("web-admin"),
  dev_rest_api: newKey("rest-api"),
  dev_streamwizard_bot: newKey("streamwizard-bot"),
};
const publicKeys = Object.values(signingKeys).map(({ d: _private, ...key }) => ({ ...key, use: "sig" }));

const settings = {
  // Inside the stack, 127.0.0.1:54321 is always the local Supabase.
  SUPABASE_URL: "http://127.0.0.1:54321",
  SUPABASE_PUBLIC_KEY: PUBLISHABLE_KEY,
  SUPABASE_SECRET_KEY: SECRET_KEY,
  TOKEN_ENCRYPTION_KEY: randomBytes(32).toString("hex"),
  WS_SERVICE_JWKS: JSON.stringify({ keys: publicKeys }),
  NODE_ENV: "development",
  STREAMWIZARD_API_URL: "http://localhost:8080",
  WS_SERVER_URL: "ws://localhost:8000",
  NEXT_PUBLIC_BASE_URL: "http://localhost:3000",
  NEXT_PUBLIC_OVERLAY_URL: "http://localhost:3001",
  NEXT_PUBLIC_CDN_URL: "http://localhost:9",
  TWITCH_CLIENT_ID: "stand-in",
  TWITCH_CLIENT_SECRET: "stand-in",
  TWITCH_WEBHOOK_SECRET: "stand-in",
  TWITCH_CONDUIT_ID: "stand-in",
  // web-admin checks that these two look like Discord ids.
  DISCORD_CLIENT_ID: "100000000000000001",
  DISCORD_CLIENT_SECRET: "stand-in",
  DISCORD_BOT_TOKEN: "stand-in",
  DISCORD_GUILD_ID: "100000000000000002",
  OBS_S3_ACCESS_KEY: "stand-in",
  OBS_S3_SECRET_KEY: "stand-in",
  OBS_S3_BUCKET: "stand-in",
  OBS_S3_ENDPOINT: "http://localhost:9",
  OBS_S3_REGION: "stand-in",
  TAILSCALE_OAUTH_CLIENT_ID: "stand-in",
  TAILSCALE_OAUTH_CLIENT_SECRET: "stand-in",
};

Bun.serve({
  hostname: "127.0.0.1",
  port: Number(process.argv[2]),
  fetch: (request) => {
    const url = new URL(request.url);
    if (url.pathname !== "/v3/configs/config/secrets/download") {
      return Response.json({ messages: ["not in the stand-in"], success: false }, { status: 404 });
    }
    const signingKey = signingKeys[url.searchParams.get("config") ?? ""] ?? webKey;
    const ownSettings = { ...settings, WS_SERVICE_SIGNING_JWK: JSON.stringify(signingKey) };
    // Doppler writes the env files itself, the CLI only saves them.
    if (url.searchParams.get("format") === "docker") {
      return new Response(Object.entries(ownSettings).map(([name, value]) => `${name}=${value}\n`).join(""));
    }
    return Response.json(ownSettings);
  },
});
