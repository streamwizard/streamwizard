import { describe, expect, it } from "bun:test";
import { tryToParsePath } from "next/dist/lib/try-to-parse-path";
import { NextRequest, type NextFetchEvent } from "next/server";
import { config, proxy } from "@/proxy";

// The way Next reads the matcher. Its own test helper (next/experimental/testing)
// loads the build code, which replaces modules other test files use.
const matchers = config.matcher.map((path) => new RegExp(tryToParsePath(path).regexStr ?? "(?!)"));
const runs = (path: string) => matchers.some((matcher) => matcher.test(path));

describe("proxy: analytics and error reports", () => {
  it("runs for every PostHog request, script files included", () => {
    for (const url of ["/ingest/e/", "/ingest/s/", "/ingest/static/lazy-recorder.js", "/ingest/array/phc_key/config.js"]) {
      expect(runs(url)).toBe(true);
    }
    expect(runs("/images/logo.png")).toBe(false);
  });

  it("sends a PostHog request on without the session cookie", async () => {
    const request = new NextRequest("https://streamwizard.org/ingest/e/?ip=1", {
      method: "POST",
      body: "{}",
      headers: { cookie: "sb-project-auth-token=SESSION", "content-type": "application/json" },
    });
    const response = await proxy(request, {} as NextFetchEvent);
    expect(response.headers.get("x-middleware-rewrite")).toBe("https://eu.i.posthog.com/e/?ip=1");
    expect(JSON.stringify([...response.headers])).not.toContain("SESSION");
    expect(response.headers.get("x-middleware-override-headers")).toBe("content-type");
  });
});

describe("proxy: the file Android verifies the app's link with", () => {
  it("leaves without a session check, a redirect or a cookie", async () => {
    expect(runs("/.well-known/assetlinks.json")).toBe(true);
    const request = new NextRequest("https://streamwizard.org/.well-known/assetlinks.json");
    const response = await proxy(request, {} as NextFetchEvent);
    expect(response.status).toBe(200);
    expect(response.headers.get("set-cookie")).toBeNull();
    expect(response.headers.get("content-security-policy")).toBeNull();
  });
});
