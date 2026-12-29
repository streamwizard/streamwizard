import "./src/lib/env";
import path from "path";
import { withSentryConfig } from "@sentry/nextjs";

// A CDN var that isn't a parseable URL (unset in CI, typo'd in an env file)
// would otherwise throw here and fail the whole config load, taking the build
// down with an "Invalid URL" that names neither the variable nor the value.
function remotePatternFor(url: string | undefined) {
  if (!url) return [];
  try {
    return [{ protocol: "https" as const, hostname: new URL(url).hostname }];
  } catch {
    console.warn(`[next.config] ignoring unparseable CDN URL: ${url}`);
    return [];
  }
}

function splitList(value: string | undefined) {
  return (value ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactCompiler: true,
  // Hosts besides localhost that may reach the dev server and its HMR
  // websocket. DEV_ALLOWED_ORIGINS adds more (comma-separated), e.g. a LAN
  // address when testing from another device.
  allowedDevOrigins: ["127.0.0.1", ...splitList(process.env.DEV_ALLOWED_ORIGINS)],
  turbopack: {
    root: path.resolve(__dirname, "../.."),
  },
  output: "standalone",
  // Post and guide share cards render on request (lib/cms/og.tsx), not at
  // build like the other OG images, so the server needs the font files.
  outputFileTracingIncludes: {
    "/blog/**": ["./src/app/fonts/Geist-*.ttf"],
    "/guides/**": ["./src/app/fonts/Geist-*.ttf"],
  },
  skipTrailingSlashRedirect: true,
  // An approval at Twitch or Discord that came too late, or a second time.
  // Supabase Auth then no longer knows which callback it was for and sends the
  // visitor to the site's own address.
  async redirects() {
    return [
      {
        source: "/",
        has: [{ type: "query", key: "error_code", value: "(bad_oauth_state|flow_state_.*)" }],
        destination: "/error?code=expired",
        permanent: false,
      },
      // Discord pages that became a part of another one, and the ones above such a part.
      ...Object.entries({ alerts: "twitch/alerts", schedule: "twitch/schedule", clips: "twitch/clips", roles: "twitch/roles", "messages/welcome": "welcome/message", welcome: "welcome/message", twitch: "twitch/schedule" }).map(([from, to]) => ({
        source: `/dashboard/discord/:guildId/${from}`,
        destination: `/dashboard/discord/:guildId/${to}`,
        permanent: false,
      })),
    ];
  },
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: [
          // Content-Security-Policy is set per-request in src/proxy.ts so
          // script-src can carry a nonce instead of 'unsafe-inline'.
          { key: "Strict-Transport-Security", value: "max-age=31536000; includeSubDomains" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          // None of these run in this app. The GPS widgets that need
          // geolocation live in web-overlay on its own origin, and the only
          // iframes here are Twitch embeds, which delegate autoplay/fullscreen
          // through their own allow attribute and are unaffected.
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
          // cdn.streamwizard.org 403s any request whose Referer is not a
          // streamwizard.org origin, so on localhost every CDN asset (landing
          // page demo clips, the theme-transition WebMs) fails to load. Sending
          // no referrer at all passes that check, so dev drops the header.
          // Staging/production keep the stricter cross-origin policy.
          {
            key: "Referrer-Policy",
            value: process.env.NODE_ENV === "development" ? "no-referrer" : "strict-origin-when-cross-origin",
          },
        ],
      },
      // Every page but the CMS draft previews: those may be framed by the
      // admin's editor (side-by-side preview), which X-Frame-Options can't
      // allow for one origin. The CSP frame-ancestors from src/proxy.ts covers
      // them instead: the admin origin there, 'none' everywhere else.
      {
        source: "/:path((?!preview/).*)",
        headers: [{ key: "X-Frame-Options", value: "DENY" }],
      },
      // CMS draft previews: the token in the path is the secret, so it must
      // never travel in a Referer, and no crawler should keep it. No
      // Cache-Control here: Next overrides it on pages, and the page is
      // dynamic, so it already goes out as private, no-store.
      {
        source: "/preview/:path*",
        headers: [
          { key: "Referrer-Policy", value: "no-referrer" },
          { key: "X-Robots-Tag", value: "noindex, nofollow, noarchive" },
        ],
      },
    ];
  },
  transpilePackages: ["@t3-oss/env-nextjs", "@t3-oss/env-core"],
  env: {
    NEXT_PUBLIC_SUPABASE_URL: process.env.SUPABASE_URL ?? "",
    NEXT_PUBLIC_SUPABASE_ANON_KEY: process.env.SUPABASE_PUBLIC_KEY ?? "",
    NEXT_PUBLIC_WS_SERVER_URL: process.env.WS_SERVER_URL ?? "",
    NEXT_PUBLIC_SENTRY_DSN: process.env.SENTRY_DSN_WEB_STREAMWIZARD ?? process.env.SENTRY_DSN ?? "",
    // Doppler's NODE_ENV (production / staging / development), captured while
    // `next build` still has it: at runtime the standalone server hard-sets
    // NODE_ENV=production and the browser bundle has it baked in. Sentry reads
    // this first (sentryEnvironment in @repo/sentry).
    APP_ENV: process.env.NODE_ENV ?? "",
    // Same reason as APP_ENV: without inlining, the client bundle
    // reads process.env.SENTRY_RELEASE as undefined and browser events carry
    // no release, so they never line up with the uploaded source maps.
    SENTRY_RELEASE: process.env.SENTRY_RELEASE ?? "",
    NEXT_PUBLIC_POSTHOG_KEY: process.env.NEXT_PUBLIC_POSTHOG_KEY ?? process.env.POSTHOG_KEY ?? "",
    NEXT_PUBLIC_POSTHOG_HOST:
      process.env.NEXT_PUBLIC_POSTHOG_HOST ?? process.env.POSTHOG_HOST ?? "https://eu.i.posthog.com",
    NEXT_PUBLIC_ASSET_CDN_URL:
      process.env.NEXT_PUBLIC_ASSET_CDN_URL ?? process.env.ASSET_CDN_URL ?? process.env.NEXT_PUBLIC_CDN_URL ?? "",
  },
  images: {
    // 512 MB; the images nobody asked for lately go first. Without a number
    // Next takes half of the free disk.
    maximumDiskCacheSize: 512 * 1024 * 1024,
    // 7 days, where Next takes 4 hours. A new picture almost always gets a new
    // address; Twitch's box art is the one that can change at the same address.
    minimumCacheTTL: 7 * 24 * 60 * 60,
    remotePatterns: [
      {
        protocol: "https",
        hostname: "static-cdn.jtvnw.net",
      },
      {
        protocol: "https",
        hostname: "vod-secure.twitch.tv",
      },
      {
        protocol: "https",
        hostname: "clips-media-assets2.twitch.tv",
      },
      {
        protocol: "https",
        hostname: "cdn.discordapp.com",
        pathname: "/icons/**",
      },
      ...remotePatternFor(process.env.NEXT_PUBLIC_CDN_URL),
      ...remotePatternFor(process.env.NEXT_PUBLIC_ASSET_CDN_URL),
    ],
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
      project: "web-streamwizard",
      authToken: process.env.SENTRY_AUTH_TOKEN,
      sourcemaps: { deleteSourcemapsAfterUpload: true },
    });
