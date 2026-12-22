import { z } from "zod";

const versionSchema = z.object({ version: z.string().min(1) });

/**
 * The build the server runs now, or null when it can't say (restarting during
 * the deploy, signed out, offline). Null is never "a new version": the next
 * check asks again.
 */
export async function fetchServerVersion(url: string): Promise<string | null> {
  try {
    const response = await fetch(url, { cache: "no-store" });
    if (!response.ok) return null;
    return versionSchema.safeParse(await response.json()).data?.version ?? null;
  } catch {
    return null;
  }
}

/** Whether the server runs another build than this tab. False while either is unknown. */
export function isOtherVersion(own: string | undefined, server: string | null | undefined): boolean {
  return !!own && !!server && own !== server;
}
