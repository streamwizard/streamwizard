"use server";
import axios from "axios";
import { countActionError, reportActionError } from "@/lib/action-error";
import { tryAuthContext } from "@/lib/auth";
import { env } from "@/lib/env";

const TAG = "irl: reset delay";

/**
 * Puts the delay of the user's running streams back to where it started. An
 * ingest that holds a stream back longer to repair a bad connection doesn't
 * shorten that by itself.
 */
export async function resetIngestDelay(): Promise<{ error: string | null }> {
  const ctx = await tryAuthContext();
  if (!ctx) return { error: "Unauthorized" };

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
    return { error: null };
  } catch (error: unknown) {
    const status = axios.isAxiosError(error) ? error.response?.status : undefined;
    // No answer means rest-api is down or misconfigured: report it. rest-api
    // reports its own 5xx, and a 4xx is the user's own state.
    if (status === undefined) reportActionError(error, TAG);
    else countActionError(error, TAG);
    if (status === 404) return { error: "No stream is coming in right now." };
    if (status === 429) return { error: "Too many resets. Try again in a minute." };
    return { error: "Couldn't reset the delay. Try again?" };
  }
}
