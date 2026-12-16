/**
 * Browser side of the font proxy: where a page asks for a Google font.
 *
 * Every app that renders overlays serves the proxy routes under this path
 * (`/api/fonts/css2` and `/api/fonts/files/...`, see `./proxy`), so a viewer's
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

/**
 * Points Google Fonts URLs in widget code (HTML, CSS or JS a streamer or a
 * template wrote) at the font proxy, so a widget that links
 * fonts.googleapis.com directly keeps working without sending its viewers to
 * Google.
 */
export function proxyGoogleFontUrls(code: string): string {
  return code
    .replace(/(?:https?:)?\/\/fonts\.googleapis\.com\/css2\?/g, `${FONT_PROXY_PATH}/css2?`)
    .replace(/(?:https?:)?\/\/fonts\.gstatic\.com\//g, `${FONT_PROXY_PATH}/files/`);
}
