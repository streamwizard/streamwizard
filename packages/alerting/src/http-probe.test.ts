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

  test("passes on the commit a service runs, and nothing that isn't one", async () => {
    const site = { id: "site", url: "https://example.org/api/health" };
    const commit = "0123456789abcdef0123456789abcdef01234567";
    stubFetch(() => Response.json({ ok: true, commit }));
    expect((await probeHttp(site, 1000)).commit).toBe(commit);
    for (const answer of [() => Response.json({ ok: true, commit: "unknown" }), () => Response.json(null), () => new Response(commit), () => new Response("{", { headers: { "content-type": "application/json" } })]) {
      stubFetch(answer);
      expect(await probeHttp(site, 1000)).toMatchObject({ ok: true, commit: undefined });
    }
    stubFetch(() => Response.json({ commit }, { status: 503 }));
    expect(await probeHttp(site, 1000)).toMatchObject({ ok: false, commit: undefined });
  });

  test("a target that says whether it is ready passes that on, and stays up", async () => {
    const bot = { id: "discord-bot", url: "http://discord-bot:3000/health", saysReady: true };
    stubFetch(() => Response.json({ ok: true, ready: false }));
    expect(await probeHttp(bot, 1000)).toMatchObject({ ok: true, ready: false });
    stubFetch(() => Response.json({ ok: true, ready: true }));
    expect(await probeHttp(bot, 1000)).toMatchObject({ ok: true, ready: true });
    stubFetch(() => Response.json({ ready: false, checks: { database: false, "rest-api": true } }));
    expect(await probeHttp(bot, 1000)).toMatchObject({ ok: true, ready: false, unreachable: ["database"] });
    stubFetch(() => new Response("OK"));
    expect(await probeHttp(bot, 1000)).toMatchObject({ ok: true, ready: undefined });
  });

  test("a request that fails is down, with the error message", async () => {
    globalThis.fetch = (async () => {
      throw new Error("connection refused");
    }) as unknown as typeof fetch;
    expect(await probeHttp({ id: "site", url: "https://example.org/" }, 1000)).toMatchObject({ ok: false, error: "connection refused" });
  });
});
