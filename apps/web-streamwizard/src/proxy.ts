import { updateSession } from "@repo/supabase/next/proxy";
import { NextResponse, type NextFetchEvent, type NextRequest } from "next/server";
import { logCrawlerVisit } from "@/lib/seo/crawler-log";
import { adminOrigin } from "@/lib/cms/admin-origin";
import { buildCsp } from "@/lib/csp";
import { env } from "@/lib/env";
import { forwardToPostHog, isPostHogPath } from "@/lib/tracking/posthog-forward";

// Crawler-facing files with no session to refresh and no page to protect.
// They reach the proxy only so a crawler fetching them can be recorded.
const CRAWLER_FILES = new Set(["/robots.txt", "/sitemap.xml", "/llms.txt"]);

export async function proxy(request: NextRequest, event: NextFetchEvent) {
  if (isPostHogPath(request.nextUrl.pathname)) return forwardToPostHog(request);

  // Handed to waitUntil, so the response does not wait for PostHog.
  const crawlerLog = logCrawlerVisit(request);
  if (crawlerLog) event.waitUntil(crawlerLog);
  if (CRAWLER_FILES.has(request.nextUrl.pathname)) return NextResponse.next();
  // The font proxy (@repo/fonts) serves public, long-cached files: no session
  // to refresh, and a refreshed cookie on the response would stop a CDN from
  // caching it.
  if (request.nextUrl.pathname.startsWith("/api/fonts/")) return NextResponse.next();
  // Read by Android itself to verify the app's sign-in link (lib/live-app.ts).
  if (request.nextUrl.pathname === "/.well-known/assetlinks.json") return NextResponse.next();
  // Browser errors on their way to Sentry (app/sentry-tunnel): no session needed.
  if (request.nextUrl.pathname === "/monitoring") return NextResponse.next();

  // Per-request nonce'd CSP. The header must be on the *request* before
  // updateSession builds its pass-through response (Next reads the nonce from
  // the forwarded request header to tag its inline scripts) and on the
  // *response* (so the browser enforces it). A static header without a nonce
  // would need script-src 'unsafe-inline', defeating CSP's XSS protection.
  const nonce = btoa(crypto.randomUUID());
  // Only the widget editor loads Monaco, which needs the policy's weakest
  // directives ('unsafe-eval' and worker-src). Grant them just there so every
  // other page — including public marketing/legal routes — runs the tighter
  // policy.
  const needsMonaco = request.nextUrl.pathname.startsWith("/dashboard/widgets/");
  // Only staging sits behind Cloudflare Access — see the cloudflareAccess
  // option doc in csp.ts for why this needs its own manifest-src carve-out.
  // NODE_ENV is "staging" there (see src/lib/env.ts).
  const cloudflareAccess = env.NODE_ENV === "staging";
  const frameAncestor = request.nextUrl.pathname.startsWith("/preview/") ? adminOrigin() : null;
  const csp = buildCsp(nonce, { monaco: needsMonaco, cloudflareAccess, frameAncestor });
  request.headers.set("content-security-policy", csp);
  // Next reads the nonce from the CSP header above for its own inline scripts,
  // but libraries that inject their own inline <script> (next-themes' anti-flash
  // script) can't see it. Expose it as a plain header so the root layout can
  // read it via headers() and forward it to those providers.
  request.headers.set("x-nonce", nonce);

  const response = await updateSession(request);
  // In dev the policy is report-only: nothing is blocked (local test nodes and
  // Supabase run on plain http/ws), but violations still log to the browser
  // console so missing directives surface before staging. The *request* header
  // above must keep the enforcing name either way — Next reads the nonce from it.
  const responseHeader =
    env.NODE_ENV === "development" ? "Content-Security-Policy-Report-Only" : "Content-Security-Policy";
  response.headers.set(responseHeader, csp);
  return response;
}

// txt/xml are listed so static files skip updateSession: they have no session
// to refresh. The three crawler-facing ones are matched again by name below,
// and leave through the early return above. So is /ingest, which leaves for
// PostHog on the first line, script files included.
export const config = {
  matcher: [
    "/((?!_next|[^?]*\\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest|txt|xml)).*)",
    "/(api|trpc)(.*)",
    "/ingest/:path*",
    "/robots.txt",
    "/sitemap.xml",
    "/llms.txt",
  ],
};
