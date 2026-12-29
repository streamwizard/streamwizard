// Asks web-streamwizard to refresh the cached pages a change touched
// (POST /api/revalidate there). Server-only: it carries the shared secret.

const TIMEOUT_MS = 5_000;

export interface Site {
  /** web-streamwizard's origin (NEXT_PUBLIC_BASE_URL). */
  url: string | undefined;
  /** CMS_REVALIDATE_SECRET, shared with web-streamwizard. */
  secret: string | undefined;
}

export interface RefreshRequest {
  tags: string[];
  /** "immediate": the old copy is never served again. "stale": one more visitor may get it. */
  mode: "stale" | "immediate";
  /** Public pages that changed, for IndexNow (the site pings on production only). */
  indexNow?: string[];
}

/** Throws when the site doesn't confirm. "no_site": this environment has none to tell (local dev). */
export async function refreshSite(site: Site, { tags, mode, indexNow = [] }: RefreshRequest): Promise<"confirmed" | "no_site"> {
  if (!site.url || !site.secret) return "no_site";
  const response = await fetch(new URL("/api/revalidate", site.url), {
    method: "POST",
    headers: { authorization: `Bearer ${site.secret}`, "content-type": "application/json" },
    body: JSON.stringify({ tags, mode, ...(indexNow.length ? { indexNow } : {}) }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
    cache: "no-store",
  });
  if (!response.ok) throw new Error(`revalidate answered ${response.status}`);
  return "confirmed";
}
