import { supabase } from "@repo/supabase";
import { reportBroadcasterError } from "@repo/supabase/queries/users/broadcaster-error";

/**
 * Runs a side step of the stream pipeline. A failure is reported under
 * `context` and reads as undefined, so the steps after it still run.
 */
export async function bestEffort<T>(
  context: string,
  broadcasterId: string,
  step: () => Promise<T>,
  extra?: Record<string, unknown>,
): Promise<T | undefined> {
  try {
    return await step();
  } catch (error) {
    reportBroadcasterError(supabase, error, context, broadcasterId, extra);
    return undefined;
  }
}
