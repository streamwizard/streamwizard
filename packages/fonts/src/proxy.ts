/**
 * Server side of the font proxy. Serves Google Fonts stylesheets and font files
 * from our own origin, so a viewer's IP address and user agent never reach
 * Google: only our server talks to fonts.googleapis.com and fonts.gstatic.com,
 * and every browser request ends here.
 *
 * Each app that renders overlays re-exports the two route handlers at the end
 * of this file:
 *   GET /api/fonts/css2?family=...       -> `handleFontCss`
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

// A family name as the font picker allows it (isValidGoogleFontFamilyName),
// then an optional axis spec like `wght@400;700` or `ital,wght@0,400;1,700`.
const familyParam = z
  .string()
  .max(300)
  .regex(/^[\p{L}\p{M}\p{N} '\-.,&()]+(?::[a-zA-Z,]+@[0-9.,;]+)?$/u);
const cssQuery = z.object({
  // The editor's font picker previews up to 60 search results in one sheet.
  families: z.array(familyParam).min(1).max(80),
  display: z.enum(["auto", "block", "swap", "fallback", "optional"]).default("swap"),
});

// The two shapes of file URL Google's stylesheets use.
const staticFilePath = z.string().max(200).regex(/^s\/[a-z0-9]+\/v\d+\/[A-Za-z0-9_-]+\.woff2$/);
const kitFileQuery = z.object({
  kit: z.string().max(400).regex(/^[A-Za-z0-9_-]+$/),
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

function encodeFamily(family: string): string {
  const [name = "", axes] = family.split(":");
  const encoded = encodeURIComponent(name).replace(/%20/g, "+");
  return axes ? `${encoded}:${axes}` : encoded;
}

/** Points every gstatic URL in a stylesheet at our own file route. */
export function rewriteFontCss(css: string): string {
  return css.replaceAll(`${FILE_ORIGIN}/`, `${FONT_PROXY_PATH}/files/`);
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

  async function css(searchParams: URLSearchParams): Promise<Response> {
    const parsed = cssQuery.safeParse({
      families: searchParams.getAll("family"),
      display: searchParams.get("display") ?? undefined,
    });
    if (!parsed.success) return plain(400, "Bad font request");

    const query = [...parsed.data.families.map((f) => `family=${encodeFamily(f)}`), `display=${parsed.data.display}`];
    const url = `${CSS_ORIGIN}/css2?${query.join("&")}`;
    let sheet: string | null;
    try {
      sheet = await cssCache.fetch(url, async () => {
        const res = await upstream(url);
        return res ? rewriteFontCss(await res.text()) : null;
      });
    } catch (err) {
      return upstreamFailed(err, "font-proxy.css");
    }
    if (sheet === null) return plain(404, "Font not found");
    return new Response(sheet, {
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

/** Next.js route handler for `/api/fonts/css2`. */
export function handleFontCss(request: Request): Promise<Response> {
  return fontProxy.css(new URL(request.url).searchParams);
}

/** Next.js route handler for `/api/fonts/files/[...path]`. */
export async function handleFontFile(
  request: Request,
  { params }: { params: Promise<{ path: string[] }> },
): Promise<Response> {
  const { path } = await params;
  return fontProxy.file(path.join("/"), new URL(request.url).searchParams);
}
