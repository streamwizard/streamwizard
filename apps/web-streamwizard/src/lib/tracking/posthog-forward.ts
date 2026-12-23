import { NextResponse, type NextRequest } from "next/server";

// posthog-js sends to /ingest on our own address (packages/posthog/src/init.ts).
// PostHog gets the headers it works with and nothing else: x-forwarded-for is
// where it reads the address for the visitor's country and for counting
// cookieless visits.
const FORWARDED_HEADERS = [
  "host",
  "accept",
  "accept-encoding",
  "content-encoding",
  "content-length",
  "content-type",
  "if-modified-since",
  "if-none-match",
  "origin",
  "transfer-encoding",
  "user-agent",
  "x-forwarded-for",
];

const API = "https://eu.i.posthog.com";
// The SDK's own scripts and the project's settings come from PostHog's CDN.
const ASSETS = "https://eu-assets.i.posthog.com";
const ASSET_PATH = /^\/(?:static|array)\//;

const PREFIX = "/ingest";

export function isPostHogPath(pathname: string): boolean {
  return pathname.startsWith(`${PREFIX}/`);
}

export function forwardToPostHog(request: NextRequest): NextResponse {
  const path = request.nextUrl.pathname.slice(PREFIX.length);
  const target = new URL(ASSET_PATH.test(path) ? ASSETS : API);
  // Set apart from the host, so the path can never name another one.
  target.pathname = path;
  target.search = request.nextUrl.search;

  const headers = new Headers();
  for (const name of FORWARDED_HEADERS) {
    const value = request.headers.get(name);
    if (value !== null) headers.set(name, value);
  }
  // PostHog checks the site against the domains a project may record. The page's
  // own address stays out: the event has it already, cleaned (scrubEvent in
  // @repo/posthog).
  const referer = request.headers.get("referer");
  if (referer && URL.canParse(referer)) headers.set("referer", `${new URL(referer).origin}/`);
  return NextResponse.rewrite(target, { request: { headers } });
}
