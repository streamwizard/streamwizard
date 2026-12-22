/**
 * Browser side of the font proxy: where a page asks for a Google font.
 *
 * Every app that renders overlays serves the proxy routes under this path
 * (`/api/fonts/css2`, `/css`, `/icon` and `/files/...`, see `./proxy`), so a viewer's
 * browser only ever talks to our own origin. The relative path also works
 * inside a widget's srcdoc iframe: its base URL is the page that holds it.
 */
export const FONT_PROXY_PATH = "/api/fonts";

/** The weights every built-in widget asks for. */
const DEFAULT_AXES = "wght@400;500;600;700";

function familyParam(family: string, axes: string): string {
  const name = encodeURIComponent(family.trim()).replace(/%20/g, "+");
  return `family=${name}:${axes}`;
}

/** Stylesheet URL for one or more Google font families, served by the font proxy. */
export function fontStylesheetHref(families: string | readonly string[], axes = DEFAULT_AXES): string {
  const list = (typeof families === "string" ? [families] : families).filter((f) => f.trim());
  const params = [...list.map((f) => familyParam(f, axes)), "display=swap"];
  return `${FONT_PROXY_PATH}/css2?${params.join("&")}`;
}

// Either Google Fonts host, with or without a path behind it, also with the
// slashes escaped as in JSON (`https:\/\/`). The lookahead keeps longer host
// names that only start the same out of it. An absolute `new URL("...")` is
// captured so it can stay: a relative path there throws and would stop the
// whole widget script.
const GOOGLE_FONT_ORIGIN =
  /(new\s+URL\(\s*["'`])?(?:https?:)?\\?\/\\?\/fonts\.(googleapis|gstatic)\.com(?![\w.:@-])/gi;

/**
 * Points Google Fonts URLs in widget code (HTML, CSS or JS a streamer or a
 * template wrote) at the font proxy, so a widget that links Google Fonts
 * directly keeps working without sending its viewers to Google. It swaps the
 * host only, so `/css2?`, the older `/css?` and `/icon?`, font files and
 * `<link rel="preconnect">` all follow. A URL that JavaScript puts together
 * from smaller pieces at run time can't be recognised here.
 */
export function proxyGoogleFontUrls(code: string): string {
  return code.replace(GOOGLE_FONT_ORIGIN, (match, newUrl: string | undefined, host: string) => {
    if (newUrl) return match;
    return host.toLowerCase() === "gstatic" ? `${FONT_PROXY_PATH}/files` : FONT_PROXY_PATH;
  });
}
