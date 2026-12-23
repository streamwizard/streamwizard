import "./src/lib/env";
import { randomUUID } from "crypto";
import path from "path";
import type { NextConfig } from "next";
import { withSentryConfig } from "@sentry/nextjs";

const turbopackRoot = path.resolve(__dirname, "../..");

// Tells an open tab that a newer build is live (components/layout/new-version-notice).
// Next loads this file several times in one build, also in child processes;
// they inherit process.env, so every load bakes in the same id.
process.env.APP_BUILD_ID ??= randomUUID();

const nextConfig: NextConfig = {
  output: "standalone",
  transpilePackages: ["@t3-oss/env-nextjs", "@t3-oss/env-core", "@repo/metrics", "@repo/alerting", "@repo/backups", "@repo/proxmox"],
  turbopack: {
    root: turbopackRoot,
  },
  images: {
    remotePatterns: cmsImagePatterns(),
    // 31 days. An image's address never gets another picture.
    minimumCacheTTL: 2_678_400,
    // 256 MB; the images nobody asked for lately go first. Without a number
    // Next takes half of the free disk.
    maximumDiskCacheSize: 256 * 1024 * 1024,
  },
  experimental: {
    // Every CMS save sends the whole post. Next's own limit is 1 MB, which a
    // long guide can reach, and then none of its saves arrive.
    serverActions: { bodySizeLimit: "4mb" },
  },
  env: {
    NEXT_PUBLIC_SUPABASE_URL: process.env.SUPABASE_URL ?? "",
    NEXT_PUBLIC_SUPABASE_ANON_KEY: process.env.SUPABASE_PUBLIC_KEY ?? "",
    NEXT_PUBLIC_SENTRY_DSN: process.env.SENTRY_DSN_WEB_ADMIN ?? process.env.SENTRY_DSN ?? "",
    // Doppler's NODE_ENV (production / staging / development), captured while
    // `next build` still has it: at runtime the standalone server hard-sets
    // NODE_ENV=production and the browser bundle has it baked in. Sentry reads
    // this first (sentryEnvironment in @repo/sentry).
    APP_ENV: process.env.NODE_ENV ?? "",
    // Same reason as APP_ENV: without inlining, the client bundle
    // reads process.env.SENTRY_RELEASE as undefined and browser events carry
    // no release, so they never line up with the uploaded source maps.
    SENTRY_RELEASE: process.env.SENTRY_RELEASE ?? "",
    APP_BUILD_ID: process.env.APP_BUILD_ID,
    NEXT_PUBLIC_WS_SERVER_URL: process.env.WS_SERVER_URL ?? "",
  },
  async redirects() {
    return [
      // Plans are managed from Users now: the row menu and each user's Plans
      // tab. The old page's list of people with a plan is the "Has a plan"
      // filter. Not permanent, so the URL stays free for a later plans page.
      { source: "/subscriptions", destination: "/users?filter=paying", permanent: false },
    ];
  },
  async headers() {
    return [
      {
        // Internal tool: nothing here belongs in an index. The root layout sets
        // robots metadata too, but that only covers HTML Next renders; this also
        // covers API routes and non-HTML responses.
        //
        // Deliberately no robots.txt Disallow to pair with this: a disallowed
        // crawler never fetches the URL, so it never sees this header, and the
        // URL can still be indexed bare. noindex has to be readable to work.
        source: "/(.*)",
        headers: [
          { key: "X-Robots-Tag", value: "noindex, nofollow" },
          // The proxy's CSP carries frame-ancestors 'none', but only on the
          // requests it runs for, and in dev it is report-only. This header is
          // on every response, so no admin page can be framed (SW-485).
          { key: "X-Frame-Options", value: "DENY" },
        ],
      },
    ];
  },
};

// Thumbnails of CMS images are made here, from the copy on the CDN. Nothing
// else is resized. Same variable as cmsAssetUrl in src/lib/cms/media/storage.ts.
function cmsImagePatterns(): URL[] {
  const cdnUrl = (process.env.NEXT_PUBLIC_CDN_URL ?? "").replace(/\/$/, "");
  return URL.canParse(cdnUrl) ? [new URL(`${cdnUrl}/cms/**`)] : [];
}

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
      project: "web-admin",
      authToken: process.env.SENTRY_AUTH_TOKEN,
      sourcemaps: { deleteSourcemapsAfterUpload: true },
    });
