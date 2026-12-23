import { afterEach, describe, expect, test } from "bun:test";
import { checkNodeHealth, fetchNodeHealth } from "./node-health";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

/** Answers every request with `response` and records what was asked. */
function stubFetch(response: () => Response) {
  const calls: { url: string; init?: RequestInit }[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), init });
    return response();
  }) as typeof fetch;
  return calls;
}

describe("fetchNodeHealth", () => {
  test("asks without following redirects or caching", async () => {
    const calls = stubFetch(() => new Response("{}", { status: 200 }));
    await fetchNodeHealth("http://100.64.0.10:3000/health", 1000);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe("http://100.64.0.10:3000/health");
    expect(calls[0]?.init).toMatchObject({ method: "GET", redirect: "manual", cache: "no-store" });
  });
});

describe("checkNodeHealth", () => {
  test("a linked node that answers ok is online", async () => {
    const calls = stubFetch(() => Response.json({ ok: true }));
    expect(await checkNodeHealth("http://100.64.0.10:3000/", "linked")).toBe("online");
    expect(calls[0]?.url).toBe("http://100.64.0.10:3000/health");
  });

  test("a redirect answer is unreachable", async () => {
    stubFetch(() => new Response(null, { status: 302, headers: { Location: "http://other.example.org/" } }));
    expect(await checkNodeHealth("http://100.64.0.10:3000", "linked")).toBe("unreachable");
  });

  test("an error status or a body without ok is unreachable", async () => {
    stubFetch(() => new Response("nope", { status: 500 }));
    expect(await checkNodeHealth("http://100.64.0.10:3000", "linked")).toBe("unreachable");
    stubFetch(() => Response.json({ ok: false }));
    expect(await checkNodeHealth("http://100.64.0.10:3000", "linked")).toBe("unreachable");
  });

  test("a node that is not linked or has no address is not asked", async () => {
    const calls = stubFetch(() => Response.json({ ok: true }));
    expect(await checkNodeHealth("http://100.64.0.10:3000", "pending")).toBe("unlinked");
    expect(await checkNodeHealth(null, "linked")).toBe("offline");
    expect(calls).toHaveLength(0);
  });
});
