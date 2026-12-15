import type { SignupSource } from "@/schemas/auth";

/*
 * First touch for sign-ups, browser side. The landing page and its UTM tags
 * are read once, when the tab first loads (instrumentation-client.ts), and
 * kept in memory only: nothing is written to cookies or storage, and nothing
 * is sent anywhere until the visitor presses a Twitch sign-in button. Then
 * the login action carries it through the Twitch round trip, and the callback
 * adds it to `login_completed` for a new account (signup-attribution.ts).
 *
 * document.referrer keeps the referrer of the first load through client-side
 * navigation, so it can be read at click time.
 */

const UTM_KEYS = ["utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term"] as const;

type Landing = Pick<SignupSource, "landing_path" | (typeof UTM_KEYS)[number]>;

let landing: Landing | null = null;

/** Call once per page load, before the app can navigate. Later calls are ignored. */
export function rememberLanding(): void {
  if (landing || typeof window === "undefined") return;
  const url = new URL(window.location.href);
  const next: Landing = { landing_path: url.pathname.slice(0, 200) };
  for (const key of UTM_KEYS) {
    const value = url.searchParams.get(key);
    if (value) next[key] = value.slice(0, 100);
  }
  landing = next;
}

// Host of the page that sent the visitor, or null for none or our own site.
function referrerHost(): string | null {
  if (!document.referrer) return null;
  try {
    const host = new URL(document.referrer).hostname.toLowerCase();
    const own = window.location.hostname.toLowerCase();
    if (host === own || host.endsWith(".streamwizard.org") || host === "streamwizard.org") return null;
    return host;
  } catch {
    return null;
  }
}

/** What the browser knows about how this visitor arrived. The server validates it. */
export function currentSignupSource(cta?: string): SignupSource {
  rememberLanding();
  return {
    ...(landing ?? { landing_path: window.location.pathname }),
    referrer: referrerHost(),
    ...(cta ? { cta } : {}),
  };
}
