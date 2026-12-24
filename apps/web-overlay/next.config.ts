import "./src/lib/env";
import fs from "fs";
import path from "path";
import type { NextConfig } from "next";
import { withSentryConfig } from "@sentry/nextjs";
import { overlayCsp } from "./src/lib/csp";

/** Monorepo root (primary lockfile) — clears Turbopack multi-lockfile root warning */
const turbopackRoot = path.resolve(__dirname, "../..");

function loadDotenvFilesIntoProcessEnv(fromDir: string) {
  const parseEnvContent = (envContent: string) => {
    envContent.split("\n").forEach((line) => {
      const trimmedLine = line.trim();
      if (!trimmedLine || trimmedLine.startsWith("#")) return;
      const normalizedLine = trimmedLine.startsWith("export ") ? trimmedLine.slice(7) : trimmedLine;
      const [key, ...valueParts] = normalizedLine.split("=");
      if (key && valueParts.length > 0) {
        const rawValue = valueParts.join("=").trim();
        const value = rawValue.replace(/^["']|["']$/g, "");
        const envKey = key.trim();
        if (!process.env[envKey]) {
          process.env[envKey] = value;
        }
      }
    });
  };

  for (const fileName of [".env.local", ".env"]) {
    const filePath = path.join(fromDir, fileName);
    if (!fs.existsSync(filePath)) continue;
    parseEnvContent(fs.readFileSync(filePath, "utf8"));
  }
}

loadDotenvFilesIntoProcessEnv(turbopackRoot);

function splitList(value: string | undefined) {
  return (value ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

const wsServerUrl = process.env.WS_SERVER_URL ?? "";

const assetCdnUrl =
  process.env.NEXT_PUBLIC_ASSET_CDN_URL ??
  process.env.ASSET_CDN_URL ??
  process.env.NEXT_PUBLIC_CDN_URL ??
  "";

const nextConfig: NextConfig = {
  env: {
    NEXT_PUBLIC_SUPABASE_URL: process.env.SUPABASE_URL ?? "",
    NEXT_PUBLIC_SUPABASE_ANON_KEY: process.env.SUPABASE_PUBLIC_KEY ?? "",
    NEXT_PUBLIC_WS_SERVER_URL: wsServerUrl,
    NEXT_PUBLIC_SENTRY_DSN: process.env.SENTRY_DSN_WEB_OVERLAY ?? process.env.SENTRY_DSN ?? "",
    // Doppler's NODE_ENV (production / staging / development), captured while
    // `next build` still has it: at runtime the standalone server hard-sets
    // NODE_ENV=production and the browser bundle has it baked in. Sentry reads
    // this first (sentryEnvironment in @repo/sentry).
    APP_ENV: process.env.NODE_ENV ?? "",
    // Same reason as APP_ENV: without inlining, the client bundle
    // reads process.env.SENTRY_RELEASE as undefined and browser events carry
    // no release, so they never line up with the uploaded source maps.
    SENTRY_RELEASE: process.env.SENTRY_RELEASE ?? "",
    NEXT_PUBLIC_ASSET_CDN_URL:
      process.env.NEXT_PUBLIC_ASSET_CDN_URL ?? process.env.ASSET_CDN_URL ?? process.env.NEXT_PUBLIC_CDN_URL ?? "",
  },
  transpilePackages: ["@t3-oss/env-nextjs", "@t3-oss/env-core"],
  // Hosts besides localhost that may reach the dev server and its HMR
  // websocket. DEV_ALLOWED_ORIGINS adds more (comma-separated), e.g. a LAN
  // address when testing from another device.
  allowedDevOrigins: ["127.0.0.1", ...splitList(process.env.DEV_ALLOWED_ORIGINS)],
  turbopack: {
    root: turbopackRoot,
  },
  reactCompiler: true,
  output: "standalone",
  async headers() {
    return [
      {
        // Overlay URLs are for OBS, never for search results. The layout already
        // sets robots metadata, but that only covers pages Next renders as HTML;
        // this header also covers API routes and any non-HTML response.
        //
        // Deliberately no robots.txt Disallow to pair with this: a disallowed
        // crawler never fetches the URL, so it never sees this header, and the
        // URL can still be indexed bare. noindex has to be readable to work.
        source: "/(.*)",
        headers: [{ key: "X-Robots-Tag", value: "noindex, nofollow" }],
      },
      {
        source: "/:overlayId",
        headers: [
          {
            key: "Content-Security-Policy",
            value: overlayCsp({ overlayUrl: process.env.NEXT_PUBLIC_OVERLAY_URL ?? "", assetCdnUrl, wsServerUrl }),
          },
        ],
      },
    ];
  },
};

export default process.env.NODE_ENV === "development"
  ? nextConfig
  : withSentryConfig(nextConfig, {
      silent: !process.env.CI,
      widenClientFileUpload: true,
      tunnelRoute: "/monitoring",
      // Source map upload. Without these three the build still succeeds but
      // every staging/production stack trace stays minified and unreadable.
      // SENTRY_AUTH_TOKEN is a *build-time* secret — it must reach the Docker
      // build (Dokploy build arg), not just the runtime env.
      org: "streamwizard",
      project: "web-overlay",
      authToken: process.env.SENTRY_AUTH_TOKEN,
      sourcemaps: { deleteSourcemapsAfterUpload: true },
    });
