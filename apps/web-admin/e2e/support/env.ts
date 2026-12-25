import { execFileSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { parseEnv } from "node:util";
import { requireLocal } from "./local-only";

// Where everything runs, and every variable the apps get. Only made-up values
// and the local Supabase stack: nothing of this computer's own settings is
// passed on, a filled-in .env included.

export const ROOT = path.resolve(__dirname, "../../../..");
/** The built apps, and what the servers print. Git-ignored. */
export const RUN_DIR = path.join(ROOT, "apps/web-admin/e2e/.run");

const local = (port: number) => `http://localhost:${port}`;
export const SITE_URL = local(3100);
export const ADMIN_URL = local(3103);
/** A second admin, for the test that puts a new version live. */
export const DEPLOY_URL = local(3104);
export const API_URL = local(3108);
/** Nothing answers here. The fixtures give the browser a picture for it. */
export const CDN_URL = "https://cdn.e2e.invalid";
const NOWHERE = "127.0.0.1:9";

export const { CI, E2E_CHROMIUM: CHROMIUM, GITHUB_STEP_SUMMARY: STEP_SUMMARY } = process.env;

interface Stack {
  url: string;
  publicKey: string;
  secretKey: string;
}

let found: Stack | undefined;

/** The running local stack, as the Supabase CLI describes it. */
export function supabaseStack(): Stack {
  if (found) return found;
  let status: Record<string, string>;
  try {
    const answer = execFileSync("supabase", ["status", "-o", "json"], { cwd: ROOT, stdio: ["ignore", "pipe", "ignore"] });
    status = JSON.parse(answer.toString()) as Record<string, string>;
  } catch {
    throw new Error("The local Supabase stack isn't running. Start it with `supabase start` first.");
  }
  const { PUBLISHABLE_KEY, SECRET_KEY } = status;
  const url = requireLocal("The Supabase API_URL", status.API_URL);
  if (!PUBLISHABLE_KEY || !SECRET_KEY) throw new Error("`supabase status` didn't say the keys of the local stack.");
  return (found = { url, publicKey: PUBLISHABLE_KEY, secretKey: SECRET_KEY });
}

/** What any program needs to run here at all. */
function system(): Record<string, string> {
  const keep = /^(PATH|HOME|TMPDIR|LANG|CI|(HTTPS?|NO)_PROXY|SSL_CERT_FILE|NODE_EXTRA_CA_CERTS)$/i;
  return Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => keep.test(entry[0]) && !!entry[1]));
}

/** Next reads the .env files of an app by itself. An empty value keeps theirs out. */
function withoutDotenv(app: string): Record<string, string> {
  const dir = path.join(ROOT, "apps", app);
  const files = existsSync(dir) ? readdirSync(dir).filter((name) => /^\.env(\.|$)/.test(name) && name !== ".env.example") : [];
  const names = files.flatMap((name) => Object.keys(parseEnv(readFileSync(path.join(dir, name), "utf8"))));
  return Object.fromEntries(names.map((name) => [name, ""]));
}

function shared() {
  const { url, publicKey, secretKey } = supabaseStack();
  return {
    SUPABASE_URL: url,
    SUPABASE_PUBLIC_KEY: publicKey,
    SUPABASE_SECRET_KEY: secretKey,
    TOKEN_ENCRYPTION_KEY: "0".repeat(64),
    STREAMWIZARD_API_URL: API_URL,
    WS_SERVER_URL: `ws://${NOWHERE}`,
    NEXT_PUBLIC_BASE_URL: SITE_URL,
    CMS_REVALIDATE_SECRET: "e2e".padEnd(32, "-"),
    TWITCH_CLIENT_ID: "e2e",
    TWITCH_CLIENT_SECRET: "e2e",
    TWITCH_WEBHOOK_SECRET: "e2e",
  };
}

/** An app doesn't start as production without a key of its own. No server here knows this one. */
function signingKey(app: string): string {
  const { privateKey } = generateKeyPairSync("ed25519");
  return JSON.stringify({ ...privateKey.export({ format: "jwk" }), kid: "e2e", svc: app });
}

/** For `next build` as well as for the server: NEXT_PUBLIC_ values are baked in. */
function nextEnv(app: string) {
  const base = shared();
  return {
    ...system(),
    ...withoutDotenv(app),
    ...base,
    NODE_ENV: "production" as const,
    NEXT_TELEMETRY_DISABLED: "1",
    // The same in every build, like on the server, so an open tab can save after a deploy.
    NEXT_SERVER_ACTIONS_ENCRYPTION_KEY: Buffer.from("e2e".padEnd(32, "-")).toString("base64"),
    WS_SERVICE_SIGNING_JWK: signingKey(app),
    NEXT_PUBLIC_SUPABASE_URL: base.SUPABASE_URL,
    NEXT_PUBLIC_SUPABASE_ANON_KEY: base.SUPABASE_PUBLIC_KEY,
    NEXT_PUBLIC_WS_SERVER_URL: base.WS_SERVER_URL,
    NEXT_PUBLIC_OVERLAY_URL: `http://${NOWHERE}`,
    NEXT_PUBLIC_CDN_URL: CDN_URL,
  };
}

export function siteEnv(): NodeJS.ProcessEnv {
  return {
    ...nextEnv("web-streamwizard"),
    NEXT_PUBLIC_BASE_URL: SITE_URL,
    WEB_ADMIN_URL: ADMIN_URL,
    TWITCH_CONDUIT_ID: "e2e",
    DISCORD_CLIENT_ID: "e2e",
    DISCORD_CLIENT_SECRET: "e2e",
    DISCORD_BOT_TOKEN: "e2e",
    DISCORD_GUILD_ID: "e2e",
  };
}

export function adminEnv(): NodeJS.ProcessEnv {
  return { ...nextEnv("web-admin"), INFLUXDB_URL: `http://${NOWHERE}`, INFLUXDB_TOKEN: "e2e", INFLUXDB_ORG: "e2e" };
}

export function restApiEnv(): NodeJS.ProcessEnv {
  return {
    ...system(),
    ...shared(),
    NODE_ENV: "development",
    PORT: new URL(API_URL).port,
    OBS_S3_ACCESS_KEY: "e2e",
    OBS_S3_BUCKET: "e2e",
    OBS_S3_ENDPOINT: `http://${NOWHERE}`,
    OBS_S3_REGION: "e2e",
    OBS_S3_SECRET_KEY: "e2e",
    TAILSCALE_OAUTH_CLIENT_ID: "e2e",
    TAILSCALE_OAUTH_CLIENT_SECRET: "e2e",
  };
}
