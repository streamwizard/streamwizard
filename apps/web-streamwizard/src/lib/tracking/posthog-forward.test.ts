import { describe, expect, it } from "bun:test";
import { NextRequest } from "next/server";
import { forwardToPostHog, isPostHogPath } from "./posthog-forward";

function forward(path: string, headers: Record<string, string> = {}) {
  const response = forwardToPostHog(new NextRequest(`https://streamwizard.org${path}`, { headers }));
  const names = response.headers.get("x-middleware-override-headers")?.split(",") ?? [];
  return {
    to: response.headers.get("x-middleware-rewrite"),
    headers: Object.fromEntries(names.map((name) => [name, response.headers.get(`x-middleware-request-${name}`)])),
  };
}

describe("forwardToPostHog", () => {
  it("passes on what PostHog needs, and no cookie or key", () => {
    const wanted = {
      host: "streamwizard.org",
      "accept-encoding": "gzip, br",
      "content-type": "text/plain",
      "content-length": "12",
      origin: "https://streamwizard.org",
      "user-agent": "Browser/1",
      "x-forwarded-for": "203.0.113.7, 10.0.0.1",
    };
    const { headers } = forward("/ingest/e/?compression=gzip-js", {
      ...wanted,
      cookie: "sb-project-auth-token=SESSION",
      authorization: "Basic KEY",
      "cf-access-jwt-assertion": "ACCESS",
      "x-any-other": "OTHER",
      referer: "https://streamwizard.org/auth/callback/twitch?code=OAUTH",
    });
    // Of the page only the site: PostHog checks it against the domains that may be recorded.
    expect(headers).toEqual({ ...wanted, referer: "https://streamwizard.org/" });
  });

  it("sends events to the API and asset paths to PostHog's CDN, with the query as it was", () => {
    expect(forward("/ingest/i/v0/e/?ip=1&_=17&compression=gzip-js").to).toBe(
      "https://eu.i.posthog.com/i/v0/e/?ip=1&_=17&compression=gzip-js",
    );
    expect(forward("/ingest/s/?compression=gzip-js").to).toBe("https://eu.i.posthog.com/s/?compression=gzip-js");
    expect(forward("/ingest/flags/?v=2").to).toBe("https://eu.i.posthog.com/flags/?v=2");
    expect(forward("/ingest/static/lazy-recorder.js?v=1.4").to).toBe(
      "https://eu-assets.i.posthog.com/static/lazy-recorder.js?v=1.4",
    );
    expect(forward("/ingest/array/phc_key/config").to).toBe("https://eu-assets.i.posthog.com/array/phc_key/config");
  });

  it("never leaves for another host", () => {
    for (const path of ["/ingest//example.com/e/", "/ingest/@example.com/e/", "/ingest/%2F%2Fexample.com/", "/ingest/\\example.com/"]) {
      expect(new URL(forward(path).to ?? "").host).toBe("eu.i.posthog.com");
    }
  });
});

describe("isPostHogPath", () => {
  it("takes /ingest/ and what is under it, not a page that starts the same", () => {
    expect(isPostHogPath("/ingest/e/")).toBe(true);
    expect(isPostHogPath("/ingest-nodes")).toBe(false);
  });
});
