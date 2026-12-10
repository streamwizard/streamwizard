"use server";
import axios from "axios";
import { reportError } from "@repo/sentry";
import { tryAuthContext } from "@/lib/auth";
import { env } from "@/lib/env";

/**
 * "Reset delay" on the live ingest card (SWIRL-426): rest-api resets the
 * auto-grown playout delay of the signed-in user's running streams.
 */
export async function resetIngestDelay(): Promise<{ ok: boolean; error?: string }> {
  const ctx = await tryAuthContext();
  if (!ctx) return { ok: false, error: "Not signed in" };

  // tryAuthContext has checked the session with getUser; this only reads its
  // access token, which rest-api verifies again.
  const {
    data: { session },
  } = await ctx.supabase.auth.getSession();

  try {
    await axios.post(`${env.STREAMWIZARD_API_URL}/api/live/ingest-sessions/reset-latency`, null, {
      headers: { Authorization: `Bearer ${session?.access_token}` },
      timeout: 10_000,
    });
    return { ok: true };
  } catch (error: unknown) {
    const status = axios.isAxiosError(error) ? error.response?.status : undefined;
    // No answer means rest-api is down or misconfigured: report it. rest-api
    // reports its own 5xx, and a 4xx is the user's own state.
    if (status === undefined) reportError(error, "irl: reset delay");
    if (status === 404) return { ok: false, error: "No running stream." };
    if (status === 429) return { ok: false, error: "Too many resets. Try again in a minute." };
    return { ok: false, error: "Could not reset the delay." };
  }
}
