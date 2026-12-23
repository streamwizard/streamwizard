import { afterEach, describe, expect, test } from "bun:test";
import { probeHttp } from "./http-probe";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

/** Answers every request with `response` and records the redirect mode asked for. */
function stubFetch(response: () => Response) {
  const redirects: (RequestRedirect | undefined)[] = [];
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    redirects.push(init?.redirect);
    return response();
  }) as typeof fetch;
  return redirects;
}

const found = () => new Response(null, { status: 302, headers: { Location: "http://other.example.org/" } });

describe("probeHttp", () => {
  test("a target follows redirects unless it says otherwise", async () => {
    const redirects = stubFetch(() => new Response("{}", { status: 200 }));
    expect(await probeHttp({ id: "site", url: "https://example.org/api/health" }, 1000)).toMatchObject({ id: "site", ok: true, statusCode: 200 });
    expect(redirects).toEqual(["follow"]);
  });

  test("a manual target does not follow a redirect, and the 3xx counts as down", async () => {
    const redirects = stubFetch(found);
    const result = await probeHttp({ id: "obs-node:gpu-1", url: "http://100.64.0.10:3000/health", redirect: "manual" }, 1000);
    expect(redirects).toEqual(["manual"]);
    expect(result).toMatchObject({ id: "obs-node:gpu-1", ok: false, statusCode: 302 });
  });

  test("expectStatus and okBelowStatus decide what counts as up", async () => {
    stubFetch(() => new Response(null, { status: 401 }));
    expect((await probeHttp({ id: "a", url: "https://example.org/", expectStatus: 401 }, 1000)).ok).toBe(true);
    expect((await probeHttp({ id: "b", url: "https://example.org/", okBelowStatus: 500 }, 1000)).ok).toBe(true);
    expect((await probeHttp({ id: "c", url: "https://example.org/" }, 1000)).ok).toBe(false);
  });

  test("a request that fails is down, with the error message", async () => {
    globalThis.fetch = (async () => {
      throw new Error("connection refused");
    }) as unknown as typeof fetch;
    expect(await probeHttp({ id: "site", url: "https://example.org/" }, 1000)).toMatchObject({ ok: false, error: "connection refused" });
  });
});
