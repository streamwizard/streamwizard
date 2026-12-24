// The oldest app and plugin builds that may open a session (LIVE_MIN_APP_VERSION
// and LIVE_PLUGIN_MIN_VERSION). Only opening one checks this, never a renew or
// an end, so a higher minimum doesn't stop a stream that runs.
//
// A client names its build in the User-Agent: "streamwizard-live-android/1.2.3".
// What comes after x.y.z is ignored, so a pre-release counts as its release. No
// readable version counts as 0.0.0.

/** What a client calls itself in its User-Agent, and what it shows when it is too old. */
const UPDATE_MESSAGES = {
  // mobile/android: net/AuthenticatedHttpClient.kt
  "streamwizard-live-android": "Your StreamWizard Live app is too old to go live. Update it and try again.",
  // crates/plugin-auth: src/client.rs
  "streamwizard-obs-plugin": "Your StreamWizard plugin for OBS is too old to connect. Update it and restart OBS.",
} as const;
export type LiveClientProduct = keyof typeof UPDATE_MESSAGES;

export const ANDROID_APP_PRODUCT = "streamwizard-live-android" satisfies LiveClientProduct;
export const OBS_PLUGIN_PRODUCT = "streamwizard-obs-plugin" satisfies LiveClientProduct;

type Version = [number, number, number];

/** The x.y.z that `text` starts with. A part of more than 5 digits is unreadable, not cut short. */
function parseVersion(text: string): Version | null {
  const match = /^(\d{1,5})\.(\d{1,5})\.(\d{1,5})(?!\d)/.exec(text);
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
}

function readBuild(userAgent: string | undefined, product: LiveClientProduct): Version | null {
  const token = userAgent?.split(/\s+/).find((part) => part.startsWith(`${product}/`));
  return token ? parseVersion(token.slice(product.length + 1)) : null;
}

function isBelow(a: Version, b: Version): boolean {
  const i = a.findIndex((part, index) => part !== b[index]);
  return i !== -1 && a[i]! < b[i]!;
}

/** The build as "x.y.z", to store and pass on. null when it isn't stated, or has a part an ingest node can't hold (a u16). */
export function clientBuildString(userAgent: string | undefined, product: LiveClientProduct): string | null {
  const build = readBuild(userAgent, product);
  return build && build.every((part) => part <= 65_535) ? build.join(".") : null;
}

export interface UpdateRequired {
  error: "Update required";
  /** For the streamer: the app shows it as it is. */
  message: string;
  min_version: string;
}

/** The body of a 426 for a build below `minimum` ("x.y.z"), or null when the client is new enough or there is no minimum. */
export function updateRequired(
  userAgent: string | undefined,
  product: LiveClientProduct,
  minimum: string | undefined,
): UpdateRequired | null {
  const min = minimum ? parseVersion(minimum) : null;
  if (!minimum || !min || !isBelow(readBuild(userAgent, product) ?? [0, 0, 0], min)) return null;
  return { error: "Update required", message: UPDATE_MESSAGES[product], min_version: minimum };
}
