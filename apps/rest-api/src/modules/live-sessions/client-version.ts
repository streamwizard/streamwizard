import type { Context } from "hono";

// Minimum client builds (SWIRL-149, streamwizard-live §4.10). The two
// session create routes refuse an app or plugin build below the minimum for
// its kind with a 426 and a "please update" message the client shows. Only
// create checks: renew and end never do, so raising a minimum never cuts a
// running stream.
//
// The build comes from the User-Agent product token the client sends,
// "streamwizard-live-android/1.2.3" or "streamwizard-obs-plugin/1.2.3"
// (a suffix after x.y.z is ignored, so a pre-release counts as its release).
// A missing or unreadable token counts as 0.0.0: older than every build
// that sends one.

/** User-Agent product of the Android app (POST /api/live/sessions). */
export const ANDROID_APP_PRODUCT = "streamwizard-live-android";
/** User-Agent product of the OBS plugin (POST /api/obs-plugin/sessions). */
export const OBS_PLUGIN_PRODUCT = "streamwizard-obs-plugin";

export const APP_UPDATE_MESSAGE =
  "This version of the StreamWizard Live app is no longer supported. Please update the app to go live.";
export const PLUGIN_UPDATE_MESSAGE =
  "This version of the StreamWizard OBS plugin is no longer supported. Please update the plugin.";

type Version = [number, number, number];

/**
 * "x.y.z" at the start of `text` (each part at most 5 digits, so "1.2.123456"
 * is unreadable, not 1.2.12345), else null. What follows is ignored: a
 * pre-release or build suffix ("1.2.3-rc1", "1.2.3+debug") counts as its
 * release, 1.2.3.
 */
export function parseVersion(text: string): Version | null {
  const m = /^(\d{1,5})\.(\d{1,5})\.(\d{1,5})(?!\d)/.exec(text);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

/** The version after `product/` in `userAgent`, or null. */
function readBuild(userAgent: string | undefined, product: string): Version | null {
  const token = userAgent?.split(/\s+/).find((t) => t.startsWith(`${product}/`));
  return token ? parseVersion(token.slice(product.length + 1)) : null;
}

/** The build `product` states in `userAgent`, or 0.0.0. */
export function clientBuild(userAgent: string | undefined, product: string): Version {
  return readBuild(userAgent, product) ?? [0, 0, 0];
}

/** The build as "x.y.z", or null when missing, unreadable or a part is over 65535 (the ingest reads u16). */
export function clientBuildString(userAgent: string | undefined, product: string): string | null {
  const v = readBuild(userAgent, product);
  return v && v.every((n) => n <= 65535) ? v.join(".") : null;
}

function below(a: Version, b: Version): boolean {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i]! < b[i]!;
  return false;
}

/**
 * The 426 answer when the caller's build is below `minimum` ("x.y.z"),
 * else null. No minimum (unset) never refuses.
 */
export function refuseOldClient(c: Context, product: string, minimum: string | undefined, message: string) {
  const min = minimum ? parseVersion(minimum) : null;
  if (!min || !below(clientBuild(c.req.header("User-Agent"), product), min)) return null;
  return c.json({ error: "Update required", message, min_version: minimum }, 426);
}
