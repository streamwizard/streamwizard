import { describe, expect, test } from "bun:test";
import { fontStylesheetHref, proxyGoogleFontUrls } from "./stylesheet";

describe("fontStylesheetHref", () => {
  test("one family, default weights, on our own origin", () => {
    expect(fontStylesheetHref("Open Sans")).toBe("/api/fonts/css2?family=Open+Sans:wght@400;500;600;700&display=swap");
  });

  test("several families in one sheet, blanks dropped", () => {
    expect(fontStylesheetHref(["Inter", " ", "Bebas Neue"], "wght@400")).toBe(
      "/api/fonts/css2?family=Inter:wght@400&family=Bebas+Neue:wght@400&display=swap",
    );
  });
});

describe("proxyGoogleFontUrls", () => {
  test("rewrites Google Fonts links in widget code", () => {
    const html = `<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Outfit:wght@700&display=swap" />`;
    expect(proxyGoogleFontUrls(html)).toBe(
      `<link rel="stylesheet" href="/api/fonts/css2?family=Outfit:wght@700&display=swap" />`,
    );
    expect(proxyGoogleFontUrls("@import url('//fonts.googleapis.com/css2?family=Inter');")).toBe(
      "@import url('/api/fonts/css2?family=Inter');",
    );
    expect(proxyGoogleFontUrls("src:url(https://fonts.gstatic.com/s/inter/v21/a.woff2)")).toBe(
      "src:url(/api/fonts/files/s/inter/v21/a.woff2)",
    );
  });

  test.each([
    [
      `<link href="https://fonts.googleapis.com/css?family=Open+Sans:400,700|Roboto&amp;subset=latin" rel="stylesheet">`,
      `<link href="/api/fonts/css?family=Open+Sans:400,700|Roboto&amp;subset=latin" rel="stylesheet">`,
    ],
    [
      `<link href="http://fonts.googleapis.com/icon?family=Material+Icons" rel="stylesheet">`,
      `<link href="/api/fonts/icon?family=Material+Icons" rel="stylesheet">`,
    ],
    ["@import url(//fonts.googleapis.com/css?family=Lato);", "@import url(/api/fonts/css?family=Lato);"],
    [`@import "https://fonts.googleapis.com/icon?family=Material+Icons";`, `@import "/api/fonts/icon?family=Material+Icons";`],
    ["l.href = 'https://fonts.googleapis.com/css?family=' + font;", "l.href = '/api/fonts/css?family=' + font;"],
    [`{"font":"https:\\/\\/fonts.googleapis.com\\/css?family=Lato"}`, `{"font":"/api/fonts\\/css?family=Lato"}`],
    // Opening a connection early would already show Google the viewer's address.
    [`<link rel="preconnect" href="https://fonts.googleapis.com">`, `<link rel="preconnect" href="/api/fonts">`],
    [`<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>`, `<link rel="preconnect" href="/api/fonts/files" crossorigin>`],
  ])("%s", (code, expected) => {
    expect(proxyGoogleFontUrls(code)).toBe(expected);
  });

  test("a widget with several links, old and new", () => {
    const widget = `
      <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
      <link href="https://fonts.googleapis.com/icon?family=Material+Icons" rel="stylesheet">
      <link href="https://fonts.googleapis.com/css?family=Lato|Roboto" rel="stylesheet">
      <link href="https://fonts.googleapis.com/css2?family=Inter&display=swap" rel="stylesheet">
      <style>@import url('https://fonts.googleapis.com/css?family=Oswald:700');
      @font-face { src: url(https://fonts.gstatic.com/s/inter/v21/a.woff2); }</style>
      <img src="https://cdn.7tv.app/emote/x.webp">`;
    const out = proxyGoogleFontUrls(widget);
    expect(out).not.toMatch(/googleapis|gstatic/);
    expect([...out.matchAll(/\/api\/fonts[^\s"')]*/g)].map(([url]) => url)).toEqual([
      "/api/fonts/files",
      "/api/fonts/icon?family=Material+Icons",
      "/api/fonts/css?family=Lato|Roboto",
      "/api/fonts/css2?family=Inter&display=swap",
      "/api/fonts/css?family=Oswald:700",
      "/api/fonts/files/s/inter/v21/a.woff2",
    ]);
    expect(out).toContain("https://cdn.7tv.app/emote/x.webp");
  });

  test.each([
    "fetch('https://api.open-meteo.com/v1/forecast')",
    "https://fonts.googleapis.com.example.com/css?family=Lato",
    "https://fonts.googleapis.com@example.com/css?family=Lato",
    "https://example.com/fonts.googleapis.com/css?family=Lato",
    "https://www.googleapis.com/youtube/v3",
    // A relative path in new URL() throws and would stop the widget's script.
    "const u = new URL('https://fonts.googleapis.com/css2');",
  ])("leaves other code alone: %s", (code) => {
    expect(proxyGoogleFontUrls(code)).toBe(code);
  });
});
