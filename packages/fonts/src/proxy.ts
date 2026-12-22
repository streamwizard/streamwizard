/**
 * Server side of the font proxy. Serves Google Fonts stylesheets and font files
 * from our own origin, so a viewer's IP address and user agent never reach
 * Google: only our server talks to fonts.googleapis.com and fonts.gstatic.com,
 * and every browser request ends here.
 *
 * Each app that renders overlays re-exports the two route handlers at the end
 * of this file:
 *   GET /api/fonts/<css2|css|icon>?...   -> `handleFontCss`
 *   GET /api/fonts/files/<path>?<query>  -> `handleFontFile`
 */
import { reportError } from "@repo/sentry";
import { createReportThrottle } from "@repo/sentry/throttle";
import { TtlCache } from "@repo/ttl-cache";
import { z } from "zod";
import { FONT_PROXY_PATH } from "./stylesheet";

const CSS_ORIGIN = "https://fonts.googleapis.com";
const FILE_ORIGIN = "https://fonts.gstatic.com";
// Google picks the font format from the user agent. A current Chrome gets
// woff2 split by unicode-range, which every browser we serve (OBS's CEF
// included) supports. Sent from our server, so it is nobody's real agent.
const UPSTREAM_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const UPSTREAM_TIMEOUT_MS = 10_000;

const DAY_MS = 24 * 60 * 60_000;
// Stylesheets point at versioned file URLs, so a day old is still correct;
// a file under a given URL never changes.
const CSS_CACHE_HEADER = "public, max-age=86400, s-maxage=86400, stale-while-revalidate=604800";
const FILE_CACHE_HEADER = "public, max-age=31536000, immutable";

// Google's three stylesheet endpoints: the current one, and the two older ones
// that widgets still link (`css?family=A:400,700|B`, `icon?family=Material+Icons`).
const sheetName = z.enum(["css2", "css", "icon"]);

// A family name as the font picker allows it (isValidGoogleFontFamilyName).
const FAMILY_NAME = "[\\p{L}\\p{M}\\p{N} '\\-.,&()]+";
// An axis spec like `wght@400;700`, `ital,wght@0,400;1,700` or `GRAD@-50..200`.
const AXES = "[a-zA-Z0-9,]+@[-0-9.,;]+";
// Older style lists like `400,700italic`, with an optional subset list after it.
const STYLES = "[a-zA-Z0-9,;. ]*(?::[a-z0-9,\\-]*)?";

// The editor's font picker previews up to 60 search results in one sheet.
const MAX_FAMILIES = 80;
const css2Family = z.string().max(300).regex(new RegExp(`^${FAMILY_NAME}(?::${AXES})?$`, "u"));
const olderFamily = z.string().max(300).regex(new RegExp(`^${FAMILY_NAME}(?::(?:${AXES}|${STYLES}))?$`, "u"));
const olderFamilies = z
  .string()
  .max(4000)
  // `A|B|` is a common typo that Google accepts.
  .transform((list) => list.split("|").filter(Boolean))
  .pipe(z.array(olderFamily).min(1).max(MAX_FAMILIES))
  .transform((list) => list.join("|"));

// Strict: a parameter we don't know is refused, not passed on or ignored.
const sheetParams = z.strictObject({
  display: z.enum(["auto", "block", "swap", "fallback", "optional"]).optional(),
  subset: z.string().max(300).regex(/^[a-z0-9,-]+$/).optional(),
  /** Only the glyphs this text needs. Its file URL grows with it, see `kitFileQuery`. */
  text: z.string().max(1000).optional(),
  effect: z.string().max(300).regex(/^[a-z0-9|-]+$/).optional(),
  icon_names: z.string().max(3000).regex(/^[a-z0-9_,]+$/).optional(),
});
const css2Query = sheetParams.extend({ family: z.array(css2Family).min(1).max(MAX_FAMILIES) });
const olderQuery = sheetParams.extend({ family: z.array(olderFamilies).min(1).max(MAX_FAMILIES) });

// The two shapes of file URL Google's stylesheets use. Large fonts (Chinese,
// Japanese, Korean, emoji) come in numbered slices, `<hash>.12.woff2`. Current
// browsers get woff2; widgets with a pasted @font-face can carry woff or ttf.
const staticFilePath = z
  .string()
  .max(500)
  .regex(/^s\/[a-z0-9]+\/v\d+\/[A-Za-z0-9_-]+(?:\.\d+)?\.(?:woff2|woff|ttf)$/);
const kitFileQuery = z.object({
  // About 4 characters for each one in the stylesheet's `text`.
  kit: z.string().max(5000).regex(/^[A-Za-z0-9_-]+$/),
  skey: z.string().max(64).regex(/^[a-f0-9]+$/),
  v: z.string().max(16).regex(/^v\d+$/),
});

type FontFile = { body: ArrayBuffer; contentType: string };

type FontProxyOptions = {
  fetch?: typeof fetch;
  /** Font files kept in memory. Browsers and any CDN in front cache them for a year. */
  maxFiles?: number;
};

function plain(status: number, message: string): Response {
  return new Response(message, { status, headers: { "Content-Type": "text/plain; charset=utf-8" } });
}

/** Encodes a value the way Google writes it: `Open+Sans:wght@400;700`. */
function encodeParam(value: string): string {
  return encodeURIComponent(value)
    .replace(/%20/g, "+")
    .replace(/%(?:3A|40|2C|3B|7C)/g, decodeURIComponent);
}

/**
 * The query as the schemas expect it. Two forms that Google shrugs off are
 * evened out first: an empty parameter counts as absent, and `&amp;` pasted
 * into CSS or JS (`amp;subset=latin`) counts as `&`.
 */
function readSheetQuery(searchParams: URLSearchParams): Record<string, string | string[]> {
  const query = new Map<string, string | string[]>();
  const families: string[] = [];
  for (const [rawKey, value] of searchParams) {
    const key = rawKey.replace(/^(?:amp;)+/, "");
    if (!value) continue;
    if (key === "family") families.push(value);
    else if (!query.has(key)) query.set(key, value);
  }
  return Object.fromEntries(query.set("family", families));
}

/** The Google URL for a stylesheet request, or null when the request is refused. */
function sheetUrl(sheet: string, searchParams: URLSearchParams): string | null {
  const name = sheetName.safeParse(sheet);
  if (!name.success) return null;
  const parsed = (name.data === "css2" ? css2Query : olderQuery).safeParse(readSheetQuery(searchParams));
  if (!parsed.success) return null;
  const { family, ...rest } = parsed.data;
  const query = [
    ...family.map((f) => `family=${encodeParam(f)}`),
    ...Object.entries(rest).map(([key, value]) => `${key}=${encodeParam(value)}`),
  ];
  return `${CSS_ORIGIN}/${name.data}?${query.join("&")}`;
}

/**
 * Points every gstatic URL in a stylesheet at our own file route. Any other URL
 * (the texture images of some `effect=` values) becomes `none`, so a proxied
 * sheet never sends the browser anywhere else.
 */
export function rewriteFontCss(css: string): string {
  return css.replace(/url\(\s*(["']?)([^)]*?)\1\s*\)/g, (_, _quote, url: string) =>
    url.startsWith(`${FILE_ORIGIN}/`) ? `url(${FONT_PROXY_PATH}/files/${url.slice(FILE_ORIGIN.length + 1)})` : "none",
  );
}

export function createFontProxy(options: FontProxyOptions = {}) {
  const fetchImpl = options.fetch ?? fetch;
  // null: Google said no (unknown family, bad axis). Kept for an hour so a
  // typo in a widget doesn't hit Google on every page load.
  const cssCache = new TtlCache<string>({ ttlMs: DAY_MS, negativeTtlMs: 60 * 60_000, maxEntries: 2000 });
  const fileCache = new TtlCache<FontFile>({
    ttlMs: 7 * DAY_MS,
    negativeTtlMs: 60 * 60_000,
    maxEntries: options.maxFiles ?? 400,
  });
  const shouldReport = createReportThrottle({ intervalMs: 60 * 60_000 });

  async function upstream(url: string): Promise<Response | null> {
    const res = await fetchImpl(url, {
      headers: { "User-Agent": UPSTREAM_USER_AGENT },
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
      // Only the two Google hosts, never where a redirect points.
      redirect: "error",
    });
    // A 4xx is Google's answer (no such font): cache it as a miss. A 429 is
    // not an answer about the font, so it is retried like an outage.
    if (res.status >= 400 && res.status < 500 && res.status !== 429) return null;
    if (!res.ok) throw new Error(`upstream answered ${res.status}`);
    return res;
  }

  function upstreamFailed(err: unknown, tag: string): Response {
    if (shouldReport(tag)) reportError(err, tag);
    return plain(502, "Font unavailable");
  }

  /** `sheet` is the last path segment: `css2`, or the older `css` and `icon`. */
  async function css(sheet: string, searchParams: URLSearchParams): Promise<Response> {
    const url = sheetUrl(sheet, searchParams);
    if (url === null) return plain(400, "Bad font request");

    let body: string | null;
    try {
      body = await cssCache.fetch(url, async () => {
        const res = await upstream(url);
        return res ? rewriteFontCss(await res.text()) : null;
      });
    } catch (err) {
      return upstreamFailed(err, "font-proxy.css");
    }
    if (body === null) return plain(404, "Font not found");
    return new Response(body, {
      headers: {
        "Content-Type": "text/css; charset=utf-8",
        "Cache-Control": CSS_CACHE_HEADER,
        "Access-Control-Allow-Origin": "*",
      },
    });
  }

  /** `path` is everything after `/api/fonts/files/`, joined with `/`. */
  async function file(path: string, searchParams: URLSearchParams): Promise<Response> {
    let url: string;
    if (staticFilePath.safeParse(path).success) {
      url = `${FILE_ORIGIN}/${path}`;
    } else if (path === "l/font") {
      const kit = kitFileQuery.safeParse(Object.fromEntries(searchParams));
      if (!kit.success) return plain(400, "Bad font request");
      url = `${FILE_ORIGIN}/l/font?${new URLSearchParams(kit.data).toString()}`;
    } else {
      return plain(400, "Bad font request");
    }

    let font: FontFile | null;
    try {
      font = await fileCache.fetch(url, async () => {
        const res = await upstream(url);
        if (!res) return null;
        return { body: await res.arrayBuffer(), contentType: res.headers.get("Content-Type") ?? "font/woff2" };
      });
    } catch (err) {
      return upstreamFailed(err, "font-proxy.file");
    }
    if (font === null) return plain(404, "Font not found");
    return new Response(font.body, {
      headers: {
        "Content-Type": font.contentType,
        "Cache-Control": FILE_CACHE_HEADER,
        // Widgets run in a sandboxed iframe with an opaque origin, and font
        // loads are CORS requests.
        "Access-Control-Allow-Origin": "*",
      },
    });
  }

  return { css, file };
}

/** The process-wide proxy the apps' route handlers use. */
export const fontProxy = createFontProxy();

/** Next.js route handler for `/api/fonts/[sheet]`. */
export async function handleFontCss(
  request: Request,
  { params }: { params: Promise<{ sheet: string }> },
): Promise<Response> {
  const { sheet } = await params;
  return fontProxy.css(sheet, new URL(request.url).searchParams);
}

/** Next.js route handler for `/api/fonts/files/[...path]`. */
export async function handleFontFile(
  request: Request,
  { params }: { params: Promise<{ path: string[] }> },
): Promise<Response> {
  const { path } = await params;
  return fontProxy.file(path.join("/"), new URL(request.url).searchParams);
}
