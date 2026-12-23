import { describe, expect, test } from "bun:test";
import { isPersonsBrowser, overlayClient } from "@/lib/overlay-client";

const CHROME = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";
const CHROME_BRANDS = ["Google Chrome", "Not?A_Brand", "Chromium"];

interface Page {
  userAgent?: string;
  brands?: string[];
  obsstudio?: { pluginVersion: string };
  framed?: boolean;
}

function windowOf({ userAgent = CHROME, brands, obsstudio, framed }: Page): Window {
  const self = {};
  return {
    self,
    top: framed ? {} : self,
    obsstudio,
    navigator: { userAgent, ...(brands ? { userAgentData: { brands: brands.map((brand) => ({ brand })) } } : {}) },
  } as unknown as Window;
}

describe("overlayClient", () => {
  test("tells OBS, a frame and a window of its own apart", () => {
    expect(overlayClient(windowOf({ obsstudio: { pluginVersion: "2.26.5" } }))).toBe("obs");
    expect(overlayClient(windowOf({ framed: true }))).toBe("embed");
    expect(overlayClient(windowOf({}))).toBe("browser");
  });
});

describe("isPersonsBrowser", () => {
  test.each<[string, Page]>([
    ["Chrome", { brands: CHROME_BRANDS }],
    ["Edge", { userAgent: `${CHROME} Edg/140.0.0.0`, brands: ["Not)A;Brand", "Chromium", "Microsoft Edge"] }],
    ["Firefox", { userAgent: "Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0" }],
    [
      "Safari on an iPhone",
      {
        userAgent:
          "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1",
      },
    ],
  ])("%s is", (_name, page) => {
    expect(isPersonsBrowser(windowOf(page))).toBe(true);
  });

  test.each<[string, Page]>([
    ["an OBS browser source", { obsstudio: { pluginVersion: "2.26.5" }, brands: CHROME_BRANDS }],
    ["OBS that hides its API", { userAgent: `${CHROME} OBS/31.0.3`, brands: CHROME_BRANDS }],
    ["a frame in another page", { framed: true, brands: CHROME_BRANDS }],
    [
      "the web view of an Android streaming app",
      {
        userAgent:
          "Mozilla/5.0 (Linux; Android 15; Pixel 9; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/140.0.0.0 Mobile Safari/537.36",
        brands: CHROME_BRANDS,
      },
    ],
    // OverlayWebSetup.kt in mobile/android gives its web view the user agent of Chrome on Windows.
    ["the web view of StreamWizard Live", { brands: ["Android WebView", "Chromium", "Not/A)Brand"] }],
    ["a web view that hides what it is", { brands: [] }],
    ["Chromium from before it had a list of names", {}],
    [
      "the web view of an iPhone streaming app",
      { userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148" },
    ],
    ["Chromium inside studio software", { brands: ["Chromium", "Not/A)Brand"] }],
    ["Chrome without a screen", { userAgent: CHROME.replace("Chrome/", "HeadlessChrome/"), brands: ["HeadlessChrome", "Chromium"] }],
  ])("%s is not", (_name, page) => {
    expect(isPersonsBrowser(windowOf(page))).toBe(false);
  });
});
