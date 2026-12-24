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
    const answer = axios.isAxiosError<{ code?: string } | undefined>(error) ? error.response : undefined;
    const noStream = answer?.status === 404 && answer.data?.code === "no_session";
    // No answer means rest-api is down or misconfigured, and a 404 without this
    // code that it doesn't have the route: report those. rest-api reports its
    // own 5xx, and any other 4xx is the user's own state.
    if (!answer || (answer.status === 404 && !noStream)) reportActionError(error, TAG);
    else countActionError(error, TAG);
    if (noStream) return { error: "No stream is coming in right now." };
    if (answer?.status === 429) return { error: "Too many resets. Try again in a minute." };
    return { error: "Couldn't reset the delay. Try again?" };
  }
}
