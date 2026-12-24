import { reportError } from "@repo/sentry";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { insertAdminAction } from "@repo/supabase/queries/platform/admin-actions";
import { TtlCache } from "@repo/ttl-cache";
import { ActionError } from "@/lib/actions/action-error";
import { ADMIN_ACTIONS, type AdminAction } from "./actions";

// Server-only. The one way an admin action gets into the admin log.

/** Whom and what an action is about. Ids only: a name, an email address or typed text has no place in the log. */
interface About {
  /** The user it is about. */
  userId?: string | null;
  /** The id of the thing it is done to: an instance, a post, a node. */
  target?: string | number | null;
}

const NOT_RECORDED = "Couldn't write this to the admin log, so nothing was opened. Try again in a minute.";

const HOUR_MS = 60 * 60 * 1000;
const recent = new TtlCache<true>({ ttlMs: HOUR_MS });

/** An action answers a refusal instead of throwing it, in one of these shapes. */
function answersFailure(result: unknown): boolean {
  if (result === false || result === null) return true;
  if (typeof result !== "object") return false;
  return ("error" in result && !!result.error) || ("ok" in result && result.ok === false);
}

/**
 * Runs an admin's action and adds its row to the admin log: who (`actorId`, from
 * the admin check), what, for whom, and whether it worked. Every action that
 * changes something goes through here, around the call that does the work;
 * logged-actions.test.ts finds the ones that don't.
 *
 * When the row can't be written, an action that `opens` something of a customer's
 * fails, so its caller never gets what it opened. Any other action has already
 * happened by then: its answer stands and Sentry gets the row that is missing.
 */
export async function logged<T>(
  actorId: string,
  action: AdminAction,
  about: About | ((result: T) => About),
  run: () => PromiseLike<T>,
): Promise<T> {
  let result: T;
  try {
    result = await run();
  } catch (error) {
    await record(actorId, action, typeof about === "function" ? {} : about, "failed");
    throw error;
  }
  const outcome = answersFailure(result) ? "failed" : "done";
  const written = await record(actorId, action, typeof about === "function" ? about(result) : about, outcome);
  if (!written && ADMIN_ACTIONS[action].opens) throw new ActionError(NOT_RECORDED);
  return result;
}

/** Adds the row. False when it couldn't be written, which goes to Sentry. */
async function record(actorId: string, action: AdminAction, about: About, result: "done" | "failed"): Promise<boolean> {
  const row = {
    actor_user_id: actorId,
    action,
    subject_user_id: about.userId ?? null,
    target: about.target == null ? null : String(about.target),
    result,
  };
  const key = ADMIN_ACTIONS[action].repeats ? JSON.stringify(row) : null;
  if (key && recent.get(key)) return true;
  try {
    await insertAdminAction(supabaseAdmin, row);
  } catch (error) {
    reportError(error, "admin-log.write", row);
    return false;
  }
  if (key) recent.set(key, true);
  return true;
}
