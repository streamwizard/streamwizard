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

  test("leaves other code alone", () => {
    const code = "fetch('https://api.open-meteo.com/v1/forecast')";
    expect(proxyGoogleFontUrls(code)).toBe(code);
  });
});
