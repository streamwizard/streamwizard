import { trackLiveApiError, type LiveApiAction } from "@repo/metrics";
import type { MiddlewareHandler } from "hono";

// Every /api/live call of a signed-in user that fails becomes one
// live_api_error point: user, action, reason and status, so staff can see it
// next to what the app sent in. Never the body, a key or an address.

declare module "hono" {
  interface ContextVariableMap {
    /** Why the route refused the call, as a short code. Without one the status decides. */
    liveFailReason: string | undefined;
  }
}

const REASON_BY_STATUS: Record<number, string> = {
  400: "bad_request",
  401: "unauthorized",
  404: "not_found",
  413: "too_large",
  426: "old_client",
  429: "rate_limited",
};

/** Goes before supabaseAuth() on a route, and reads the user after the handler ran. */
export function trackLiveFailures(action: LiveApiAction): MiddlewareHandler {
  return async (c, next) => {
    await next();
    const { status } = c.res;
    const { user, liveFailReason } = c.var;
    if (status < 400 || !user) return;
    trackLiveApiError({
      userId: user.id,
      action,
      reason: liveFailReason ?? REASON_BY_STATUS[status] ?? "failed",
      status,
    });
  };
}
