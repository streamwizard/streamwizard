// An overlay's address is its only secret: whoever has <overlay host>/<slug>
// can load the overlay. So the slug is taken out of everything Sentry gets.

// What `generateSlug` (@repo/supabase/overlay-slug) makes: a name and 16
// random characters. Recognized in any address, also one without a host. A
// file name such as /chunks/app-0123456789abcdef.js isn't one.
const SLUG_PATH = /(\/|%2F)[a-z0-9-]*-[a-z0-9]{16}(?![\w-]|\.\w)/gi;

// Older slugs are too short to recognize, so those need the overlay host in
// front. They stop working on LEGACY_SLUG_CUTOFF; until then web-overlay, which
// also has addresses without a host, can't send traces from production.
const OVERLAY_URL = /(:\/\/overlay[\w.-]*(?::\d+)?\/)(?!(?:api|_next|monitoring|obs-welcome)(?:[/?#\s"']|$))[^/?#\s"'\\]+/gi;

export function redactOverlayAddress(value: string): string {
  if (!value.includes("/") && !/%2f/i.test(value)) return value;
  return value.replace(OVERLAY_URL, "$1[overlay]").replace(SLUG_PATH, "$1[overlay]");
}
