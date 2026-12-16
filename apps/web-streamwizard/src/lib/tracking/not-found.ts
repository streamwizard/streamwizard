import type { EventMap } from "@repo/posthog";

/*
 * What a 404 knows about the link that led to it, for `page_not_found`.
 * Pure, so it is tested without a browser (not-found.test.ts); the 404 page
 * feeds it from window.location, document.referrer and the navigation timing.
 */

type NotFoundProps = EventMap["page_not_found"];

interface NotFoundInput {
  /** window.location.href of the 404. */
  href: string;
  /** document.referrer. On a client-side navigation it still names the first page of the tab. */
  referrer: string;
  /** Whether the 404 is the document the browser loaded, not a client-side navigation. */
  fullLoad: boolean;
  /** The in-app path before this one, on a client-side navigation. */
  previousPath: string | null;
}

const MAX_PATH = 200;

function isOwnHost(host: string): boolean {
  return host === "streamwizard.org" || host.endsWith(".streamwizard.org");
}

export function describeNotFound({ href, referrer, fullLoad, previousPath }: NotFoundInput): NotFoundProps {
  const url = new URL(href);
  const path = url.pathname.slice(0, MAX_PATH);

  if (!fullLoad) {
    return {
      path,
      source: "internal",
      referrer_host: url.hostname,
      referrer_path: previousPath?.slice(0, MAX_PATH) ?? null,
      navigation: "client",
    };
  }

  let from: URL | null = null;
  try {
    from = referrer ? new URL(referrer) : null;
  } catch {
    from = null;
  }
  if (!from) return { path, source: "direct", referrer_host: null, referrer_path: null, navigation: "load" };

  const host = from.hostname.toLowerCase();
  const own = host === url.hostname.toLowerCase() || isOwnHost(host);
  return {
    path,
    source: own ? "internal" : "external",
    referrer_host: host,
    // Browsers send other sites only the origin anyway (strict-origin-when-cross-origin).
    referrer_path: own ? from.pathname.slice(0, MAX_PATH) : null,
    navigation: "load",
  };
}
