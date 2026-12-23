# @repo/fonts

Serves Google Fonts from our own origin. Overlays and the dashboard let streamers pick any family
from the Google Fonts catalog; loading those straight from fonts.googleapis.com would send every
viewer's IP address and user agent to Google. Instead the browser asks our app, and only our
server talks to Google. Stylesheets are cached for a day and font files for a week in process
(50 MB together, the oldest go first), and the responses carry long `Cache-Control` headers so
browsers and the CDN keep them too.

## Entry points

| Import | Use it for |
|--------|-----------|
| `@repo/fonts/stylesheet` | Browser-safe. `fontStylesheetHref(families, axes?)` builds the stylesheet URL for one or more families; `proxyGoogleFontUrls(code)` points Google Fonts URLs in widget code (HTML, CSS, JS) at the proxy; `FONT_PROXY_PATH` is `/api/fonts`. |
| `@repo/fonts/proxy` | Server-only. `handleFontCss` and `handleFontFile` are the route handlers for the two routes below; `fontProxy.css(sheet, searchParams)` and `fontProxy.file(path, searchParams)` do the work; `createFontProxy({ fetch })` builds one with its own caches (tests). |

## Routes an app mounts

Every app that renders overlays or the font picker mounts both, each a one-line re-export:

- `src/app/api/fonts/[sheet]/route.ts`: `export { handleFontCss as GET } from "@repo/fonts/proxy";`
- `src/app/api/fonts/files/[...path]/route.ts`: `export { handleFontFile as GET } from "@repo/fonts/proxy";`

Mounted today in web-streamwizard and web-overlay.

## What the proxy accepts

- **Stylesheets:** `css2?`, and the older `css?` and `icon?` that many widgets still link. Known
  parameters are `family`, `display`, `subset`, `text`, `effect` and `icon_names`; any other
  parameter is a 400.
- **Files:** `s/<font>/v<n>/<hash>.woff2` (also `<hash>.<slice>.woff2`, `.woff` and `.ttf`) and
  `l/font?kit=...&skey=...&v=...`, the shapes Google's stylesheets use.
- **Size:** an answer above 8 MB is refused with a 404. The biggest icon font is 5.4 MB, a normal
  font slice about 100 KB. A whole Chinese, Japanese or Korean font as one `.ttf` is bigger; use its
  stylesheet, which has the font in slices.
- **Number:** 1000 fonts a minute per address that we don't have yet, then a 429. Fonts in the cache
  are never counted, so overlays that reload together keep their fonts. We read at most 8 answers
  from Google at the same time; the rest wait.
- **Not covered:** a URL that a widget's JavaScript builds from smaller pieces at run time, or passes
  to `new URL()`, can't be rewritten, so the page's CSP blocks it.

## Environment

None.
