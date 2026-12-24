import { type Context, Hono } from "hono";
import { getBunServer } from "hono/bun";
import { reportError } from "@repo/sentry";
import type { createAccountDeleter } from "@repo/supabase/queries/accounts/deletion";
import { AttemptLimiter } from "@/lib/attempt-limiter";
import { reportThrottled } from "@/lib/report-throttled";
import { supabaseAuth } from "@/middleware/auth";

// /api/account: the signed-in user's own account, for the StreamWizard Live
// phone app (Bearer access token): whether it is set up, and deleting it. The
// account comes from the token, never from the request, so nobody can name
// another one. The app asks "Delete account?" first, like the website does.
// Mounted after the "/api/*" CORS and Supabase middleware in app.ts.

/** The app asks after a sign-in, when it starts, and when the streamer taps "Check again". */
const READS_PER_USER = 30;
const READ_WINDOW_MS = 60 * 1000;
/** A deletion that stopped can be asked for again, a few times. */
const DELETES_PER_USER = 5;
const DELETE_WINDOW_MS = 15 * 60 * 1000;
/** Stopping a Cloud OBS container takes a while. Below the 100 seconds after which Cloudflare gives up. */
const DELETE_ANSWER_WITHIN_S = 90;

interface AccountRouteDeps {
  deleteAccount: ReturnType<typeof createAccountDeleter>;
  /** Whether the user connected Twitch on the website, where every account is set up. Throws when it can't be read. */
  isSetUp: (userId: string) => Promise<boolean>;
}

export function createAccountRoutes({ deleteAccount, isSetUp }: AccountRouteDeps): Hono {
  const routes = new Hono();
  const reads = new AttemptLimiter({ windowMs: READ_WINDOW_MS });
  const deletes = new AttemptLimiter({ windowMs: DELETE_WINDOW_MS });
  const tooMany = (c: Context, wait: number) => {
    c.header("Retry-After", String(wait));
    return c.json({ error: "rate_limited" }, 429);
  };
  /** Deletions in progress. A phone that stopped waiting and asks again gets the answer of the first one. */
  const running = new Map<string, Promise<unknown>>();

  function deleteOnce(userId: string): Promise<unknown> {
    let deletion = running.get(userId);
    if (!deletion) {
      deletion = deleteAccount(userId, { reason: "requested", revokeTwitch: true }).finally(() => running.delete(userId));
      running.set(userId, deletion);
    }
    return deletion;
  }

  // The app sends the user to the website first while web_setup is false.
  routes.get("/", supabaseAuth(), async (c) => {
    c.header("Cache-Control", "no-store");
    const user = c.var.user;
    if (!user) return c.json({ error: "Unauthorized" }, 401);
    const wait = reads.take([{ key: `user:${user.id}`, limit: READS_PER_USER }]);
    if (wait !== null) return tooMany(c, wait);
    try {
      return c.json({ web_setup: await isSetUp(user.id) });
    } catch (error) {
      reportThrottled(error, "accounts.web-setup", { userId: user.id });
      return c.json({ error: "failed" }, 500);
    }
  });

  routes.delete("/", supabaseAuth(), async (c) => {
    c.header("Cache-Control", "no-store");
    const user = c.var.user;
    if (!user) return c.json({ error: "Unauthorized" }, 401);
    const wait = deletes.take([{ key: `user:${user.id}`, limit: DELETES_PER_USER }]);
    if (wait !== null) return tooMany(c, wait);
    // Bun closes a connection that is quiet for 10 seconds.
    getBunServer<Partial<Bun.Server<unknown>>>(c)?.timeout?.(c.req.raw, DELETE_ANSWER_WITHIN_S);
    try {
      await deleteOnce(user.id);
    } catch (error) {
      reportError(error, "accounts.delete: requested in the app", { userId: user.id });
      return c.json({ error: "failed" }, 500);
    }
    return c.body(null, 204);
  });

  return routes;
}
