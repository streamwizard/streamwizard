import { describe, expect, mock, spyOn, test } from "bun:test";

const realSentry = await import("@repo/sentry");
mock.module("@repo/sentry", () => ({ ...realSentry, reportError: () => {} }));

const { createFontProxy, fontProxy, handleFontFile, rewriteFontCss } = await import("./proxy");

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

  test("drops any other URL, like the texture images of some effects", () => {
    expect(rewriteFontCss(".font-effect-ice { background-image: url(//example.com/patterns/ice.png?v=2); }")).toBe(
      ".font-effect-ice { background-image: none; }",
    );
  });
});

describe("css", () => {
  test("fetches the sheet from Google once and serves it rewritten", async () => {
    const { impl, calls } = fakeFetch(() => new Response(SHEET));
    const proxy = createFontProxy({ fetch: impl });
    const params = new URLSearchParams("family=Open+Sans:wght@400;700&family=Inter&display=swap");

    const res = await proxy.css("css2", params);
    await proxy.css("css2", params);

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
      expect((await proxy.css("css2", new URLSearchParams(q))).status).toBe(400);
    }
    expect(calls).toHaveLength(0);
  });

  test("a 4xx from Google is a cached 404", async () => {
    const { impl, calls } = fakeFetch(() => new Response("no", { status: 400 }));
    const proxy = createFontProxy({ fetch: impl });
    const params = new URLSearchParams("family=Nope");
    expect((await proxy.css("css2", params)).status).toBe(404);
    expect((await proxy.css("css2", params)).status).toBe(404);
    expect(calls).toHaveLength(1);
  });

  test("an outage is a generic 502 and is retried next time", async () => {
    const { impl, calls } = fakeFetch(() => new Response("down", { status: 503 }));
    const proxy = createFontProxy({ fetch: impl });
    const params = new URLSearchParams("family=Inter");
    const res = await proxy.css("css2", params);
    expect(res.status).toBe(502);
    expect(await res.text()).toBe("Font unavailable");
    await proxy.css("css2", params);
    expect(calls).toHaveLength(2);
  });
});

describe("css: every link form widgets use", () => {
  // [sheet, query as the browser sends it, URL we ask Google for]
  const accepted: [string, string, string][] = [
    ["css", "family=Open+Sans:400,700|Roboto", "css?family=Open+Sans:400,700|Roboto"],
    ["css", "family=Open+Sans:400,700italic%7CRoboto:bold,bi&subset=latin,latin-ext&display=swap",
      "css?family=Open+Sans:400,700italic|Roboto:bold,bi&display=swap&subset=latin,latin-ext"],
    ["css", "family=Roboto:400,700:latin,greek|Lato:", "css?family=Roboto:400,700:latin,greek|Lato:"],
    ["css", "family=Roboto:ital,wght@0,400;1,700|Lato|", "css?family=Roboto:ital,wght@0,400;1,700|Lato"],
    ["css", "family=Lobster&effect=fire|3d-float", "css?family=Lobster&effect=fire|3d-float"],
    ["css", "family=Roboto&amp;subset=latin&text=&display=", "css?family=Roboto&subset=latin"],
    ["css", "family=Roboto&text=Hi+%26+%3Cbye%3E", "css?family=Roboto&text=Hi+%26+%3Cbye%3E"],
    ["icon", "family=Material+Icons", "icon?family=Material+Icons"],
    ["icon", "family=Material+Icons|Material+Icons+Outlined", "icon?family=Material+Icons|Material+Icons+Outlined"],
    ["css2", "family=Roboto&text=Hello&subset=latin", "css2?family=Roboto&subset=latin&text=Hello"],
    ["css2", "family=Roboto:ital,wght@0,100..900;1,100..900", "css2?family=Roboto:ital,wght@0,100..900;1,100..900"],
    ["css2", "family=Material+Symbols+Outlined:opsz,wght,FILL,GRAD@20..48,100..700,0..1,-50..200&icon_names=home,zoom_in",
      "css2?family=Material+Symbols+Outlined:opsz,wght,FILL,GRAD@20..48,100..700,0..1,-50..200&icon_names=home,zoom_in"],
    ["css2", "family=Bitcount+Prop+Single:SZP1,XPN1@0,10", "css2?family=Bitcount+Prop+Single:SZP1,XPN1@0,10"],
  ];
  test.each(accepted)("%s?%s", async (sheet, query, upstream) => {
    const { impl, calls } = fakeFetch(() => new Response(SHEET));
    const res = await createFontProxy({ fetch: impl }).css(sheet, new URLSearchParams(query));
    expect(res.status).toBe(200);
    expect(calls).toEqual([`https://fonts.googleapis.com/${upstream}`]);
  });

  const refused: [string, string][] = [
    ["css", ""],
    ["css", "family="],
    ["css", "family=|"],
    ["css", "family=Roboto&foo=bar"],
    ["css", "family=Roboto&url=https://example.com/"],
    ["css", "family=https://example.com/x"],
    ["css", "family=Roboto|</style>"],
    ["css", "family=Roboto:400/../../x"],
    ["css", "family=Roboto&subset=latin/../x"],
    ["css", "family=Roboto&effect=../fire"],
    ["css", "family=Roboto&display=evil"],
    ["css", `family=Roboto&text=${"x".repeat(1001)}`],
    ["css", `family=${Array.from({ length: 81 }, () => "Lato").join("|")}`],
    ["icon", "family=Material+Icons&foo=bar"],
    ["css2", "family=Roboto|Lato"],
    ["css2", "family=Roboto&foo=bar"],
    ["css2", "family=Material+Symbols+Outlined&icon_names=a/b"],
    ["earlyaccess", "family=Roboto"],
    ["../css", "family=Roboto"],
    ["", "family=Roboto"],
  ];
  test.each(refused)("refuses %s?%s without calling Google", async (sheet, query) => {
    const { impl, calls } = fakeFetch(() => new Response(SHEET));
    const res = await createFontProxy({ fetch: impl }).css(sheet, new URLSearchParams(query));
    expect(res.status).toBe(400);
    expect(calls).toHaveLength(0);
  });
});

test("never follows a redirect away from Google", async () => {
  const redirects: (string | undefined)[] = [];
  const impl = (async (_input: string | URL | Request, init?: RequestInit) => {
    redirects.push(init?.redirect);
    return new Response(SHEET);
  }) as typeof fetch;
  await createFontProxy({ fetch: impl }).css("css", new URLSearchParams("family=Roboto"));
  expect(redirects).toEqual(["error"]);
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

  test("serves every static file shape Google returns", async () => {
    const { impl, calls } = fakeFetch(woff2);
    const proxy = createFontProxy({ fetch: impl });
    const paths = [
      // Numbered slices: every Chinese, Japanese, Korean and emoji font.
      "s/notocoloremoji/v50/Yq6P-KqIXTD0t4D9z1ESnKM3-HpFabsE4tq3luCC7p-aXxcn.10.woff2",
      "s/inter/v21/UcCO3FwrK3iLTeHuS_nVMrMxCp50SjIw2boKoduKmMEVuLyfAZ9hjg.woff",
      "s/inter/v21/UcCO3FwrK3iLTeHuS_nVMrMxCp50SjIw2boKoduKmMEVuLyfMZg.ttf",
      "s/materialsymbolsoutlined/v391/kJF1BvYX7BgnkSrUwT8OhrdQw4oELdPIeeII9v6oDMzByHX9rA6RzaxHMPdY43zj-jCxv3fzvRNU22ZXGJpEpjC_1v-p_4MrImHCIJIZrDCvHOej.woff2",
    ];
    for (const path of paths) expect((await proxy.file(path, new URLSearchParams())).status).toBe(200);
    expect(calls).toEqual(paths.map((path) => `https://fonts.gstatic.com/${path}`));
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
    for (const path of [
      "s/inter/v21/../../../etc.woff2",
      "s/inter/v21/x..woff2",
      "s/inter/v21/x.1.2.woff2",
      "s/inter/v21/x.svg",
      "s/inter/v21/x.woff2?y",
      "s/inter/v21/x.woff2\n",
      "s/inter/latest/x.woff2",
      "admin",
      "//evil.com/x.woff2",
    ]) {
      expect((await proxy.file(path, new URLSearchParams())).status).toBe(400);
    }
    expect((await proxy.file("l/font", new URLSearchParams("kit=a&skey=zz&v=v1"))).status).toBe(400);
    expect(calls).toHaveLength(0);
  });
});

describe("limits", () => {
  const MB = 1024 * 1024;
  const none = new URLSearchParams();
  const fileOf = (n: number) => `s/inter/v21/file${n}.woff2`;
  const answer = (bytes: number) => () => new Response(new Uint8Array(bytes), { headers: { "Content-Type": "font/woff2" } });

  test("keeps less than 50 MB after 500 different files and 500 different stylesheets", async () => {
    const sheet = "x".repeat(300_000);
    const proxy = createFontProxy({
      fetch: (async (url: string | URL | Request) =>
        String(url).includes("gstatic") ? answer(300_000)() : new Response(sheet)) as typeof fetch,
    });
    let most = 0;
    for (let n = 0; n < 500; n++) {
      expect((await proxy.file(fileOf(n), none)).status).toBe(200);
      expect((await proxy.css("css2", new URLSearchParams(`family=Inter&text=${n}`))).status).toBe(200);
      most = Math.max(most, proxy.cachedBytes());
    }
    expect(most).toBeGreaterThan(40 * MB);
    expect(most).toBeLessThanOrEqual(50 * MB);
  });

  test("passes on the biggest icon font, and refuses a bigger answer without keeping it", async () => {
    const icons = createFontProxy({ fetch: fakeFetch(answer(5.5 * MB)).impl });
    expect((await (await icons.file(fileOf(1), none)).arrayBuffer()).byteLength).toBe(5.5 * MB);

    // Stops reading a file that never ends.
    let sent = 0;
    const endless = () =>
      new Response(
        new ReadableStream({
          pull(controller) {
            sent += MB;
            controller.enqueue(new Uint8Array(MB));
          },
        }),
      );
    const { impl, calls } = fakeFetch(endless);
    const proxy = createFontProxy({ fetch: impl });
    expect((await proxy.file(fileOf(2), none)).status).toBe(404);
    expect((await proxy.css("css2", new URLSearchParams("family=Inter"))).status).toBe(404);
    expect(sent).toBeLessThan(24 * MB);
    expect(proxy.cachedBytes()).toBeLessThan(1000);
    // It is remembered that they are refused, so they aren't fetched again.
    expect((await proxy.file(fileOf(2), none)).status).toBe(404);
    expect(calls).toHaveLength(2);
  });

  test("limits the new fonts one address asks for, and nothing we already have", async () => {
    const { impl, calls } = fakeFetch(answer(10));
    const proxy = createFontProxy({ fetch: impl });
    for (let n = 0; n < 1000; n++) expect((await proxy.file(fileOf(n), none, "203.0.113.1")).status).toBe(200);

    const refused = await proxy.file(fileOf(1000), none, "203.0.113.1");
    expect(refused.status).toBe(429);
    expect(refused.headers.get("Retry-After")).toBe("60");
    expect((await proxy.css("css2", new URLSearchParams("family=Inter"), "203.0.113.1")).status).toBe(429);
    expect(calls).toHaveLength(1000);

    // Overlays that reload with the same fonts, and other addresses, go on.
    expect((await proxy.file(fileOf(5), none, "203.0.113.1")).status).toBe(200);
    expect((await proxy.file(fileOf(1000), none, "203.0.113.2")).status).toBe(200);
  });

  test("reads at most 8 answers from Google at the same time", async () => {
    let open = 0;
    let most = 0;
    const slow = (async () => {
      most = Math.max(most, ++open);
      await new Promise((resolve) => setTimeout(resolve, 1));
      open--;
      return answer(10)();
    }) as unknown as typeof fetch;
    const proxy = createFontProxy({ fetch: slow });
    const all = await Promise.all(Array.from({ length: 50 }, (_, n) => proxy.file(fileOf(n), none)));
    expect(all.every((res) => res.status === 200)).toBe(true);
    expect(most).toBe(8);
  });
});

test("the route handler counts per visitor's address", async () => {
  const file = spyOn(fontProxy, "file").mockResolvedValue(new Response());
  // Once behind Cloudflare, once straight to our proxy.
  for (const caller of ["172.68.10.20", "198.51.100.7"]) {
    const headers = { "cf-connecting-ip": "203.0.113.9", "x-forwarded-for": caller };
    await handleFontFile(new Request("https://example.com/api/fonts/files/s/inter/v21/a.woff2", { headers }), {
      params: Promise.resolve({ path: ["s", "inter", "v21", "a.woff2"] }),
    });
  }
  expect(file.mock.calls[0]?.[0]).toBe("s/inter/v21/a.woff2");
  expect(file.mock.calls.map((call) => call[2])).toEqual(["203.0.113.9", "198.51.100.7"]);
  file.mockRestore();
});
