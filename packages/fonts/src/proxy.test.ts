import { describe, expect, mock, test } from "bun:test";

const realSentry = await import("@repo/sentry");
mock.module("@repo/sentry", () => ({ ...realSentry, reportError: () => {} }));

const { createFontProxy, rewriteFontCss } = await import("./proxy");

const SHEET = `@font-face {
  font-family: 'Inter';
  src: url(https://fonts.gstatic.com/s/inter/v21/UcC73FwrK3iLTeHuS_nVMrMxCp50SjIa1ZL7.woff2) format('woff2');
}
@font-face {
  src: url(https://fonts.gstatic.com/l/font?kit=UcCB3Fwr&skey=c491285d6722e4fa&v=v21) format('woff2');
}`;

function fakeFetch(respond: (url: string) => Response) {
  const calls: string[] = [];
  const impl = (async (input: string | URL | Request, init?: RequestInit) => {
    calls.push(String(input));
    expect(new Headers(init?.headers).get("User-Agent")).toContain("Chrome");
    return respond(String(input));
  }) as typeof fetch;
  return { impl, calls };
}

describe("rewriteFontCss", () => {
  test("points every gstatic URL at our file route", () => {
    const out = rewriteFontCss(SHEET);
    expect(out).not.toContain("gstatic");
    expect(out).toContain("url(/api/fonts/files/s/inter/v21/UcC73FwrK3iLTeHuS_nVMrMxCp50SjIa1ZL7.woff2)");
    expect(out).toContain("url(/api/fonts/files/l/font?kit=UcCB3Fwr&skey=c491285d6722e4fa&v=v21)");
  });
});

describe("css", () => {
  test("fetches the sheet from Google once and serves it rewritten", async () => {
    const { impl, calls } = fakeFetch(() => new Response(SHEET));
    const proxy = createFontProxy({ fetch: impl });
    const params = new URLSearchParams("family=Open+Sans:wght@400;700&family=Inter&display=swap");

    const res = await proxy.css(params);
    await proxy.css(params);

    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toContain("text/css");
    expect(await res.text()).not.toContain("gstatic");
    expect(calls).toEqual([
      "https://fonts.googleapis.com/css2?family=Open+Sans:wght@400;700&family=Inter&display=swap",
    ]);
  });

  test("refuses junk before calling Google", async () => {
    const { impl, calls } = fakeFetch(() => new Response(SHEET));
    const proxy = createFontProxy({ fetch: impl });
    for (const q of [
      "",
      "family=</style><script>",
      "family=Inter:wght@400&display=evil",
      "family=Inter&family=" + "x".repeat(400),
      Array.from({ length: 81 }, () => "family=Inter").join("&"),
    ]) {
      expect((await proxy.css(new URLSearchParams(q))).status).toBe(400);
    }
    expect(calls).toHaveLength(0);
  });

  test("a 4xx from Google is a cached 404", async () => {
    const { impl, calls } = fakeFetch(() => new Response("no", { status: 400 }));
    const proxy = createFontProxy({ fetch: impl });
    const params = new URLSearchParams("family=Nope");
    expect((await proxy.css(params)).status).toBe(404);
    expect((await proxy.css(params)).status).toBe(404);
    expect(calls).toHaveLength(1);
  });

  test("an outage is a generic 502 and is retried next time", async () => {
    const { impl, calls } = fakeFetch(() => new Response("down", { status: 503 }));
    const proxy = createFontProxy({ fetch: impl });
    const params = new URLSearchParams("family=Inter");
    const res = await proxy.css(params);
    expect(res.status).toBe(502);
    expect(await res.text()).toBe("Font unavailable");
    await proxy.css(params);
    expect(calls).toHaveLength(2);
  });
});

describe("file", () => {
  const woff2 = () => new Response(new Uint8Array([0x77, 0x4f, 0x46, 0x32]), { headers: { "Content-Type": "font/woff2" } });

  test("serves a static file with a long cache and CORS for sandboxed widgets", async () => {
    const { impl, calls } = fakeFetch(woff2);
    const proxy = createFontProxy({ fetch: impl });
    const res = await proxy.file("s/inter/v21/UcC73FwrK3iLTeHuS_nVMrMxCp50SjIa1ZL7.woff2", new URLSearchParams());
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toContain("immutable");
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe("*");
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(new Uint8Array([0x77, 0x4f, 0x46, 0x32]));
    expect(calls).toEqual(["https://fonts.gstatic.com/s/inter/v21/UcC73FwrK3iLTeHuS_nVMrMxCp50SjIa1ZL7.woff2"]);
  });

  test("serves a kit file, keeping only the three known params", async () => {
    const { impl, calls } = fakeFetch(woff2);
    const proxy = createFontProxy({ fetch: impl });
    const res = await proxy.file("l/font", new URLSearchParams("kit=UcCB3Fwr&skey=c491285d6722e4fa&v=v21"));
    expect(res.status).toBe(200);
    expect(calls).toEqual(["https://fonts.gstatic.com/l/font?kit=UcCB3Fwr&skey=c491285d6722e4fa&v=v21"]);
  });

  test("never fetches a path outside the font file shapes", async () => {
    const { impl, calls } = fakeFetch(woff2);
    const proxy = createFontProxy({ fetch: impl });
    for (const path of ["s/inter/v21/../../../etc.woff2", "s/inter/v21/x.ttf", "admin", "//evil.com/x.woff2"]) {
      expect((await proxy.file(path, new URLSearchParams())).status).toBe(400);
    }
    expect((await proxy.file("l/font", new URLSearchParams("kit=a&skey=zz&v=v1"))).status).toBe(400);
    expect(calls).toHaveLength(0);
  });
});
