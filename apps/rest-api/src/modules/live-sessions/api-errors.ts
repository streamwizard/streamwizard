import type { MiddlewareHandler } from "hono";
import { trackLiveApiError, type LiveApiAction } from "@repo/metrics";

// Every failed /api/live call of a signed-in user becomes one live_api_error
// point (SWIRL-498): user, action, reason code, status. Never the body or the
// IP. A route names its reason with c.set("liveFailReason", ...); without one
// the status picks it.

declare module "hono" {
  interface ContextVariableMap {
    liveFailReason: string | undefined;
  }
}

const STATUS_REASONS: Record<number, string> = {
  400: "bad_request",
  401: "unauthorized",
  404: "not_found",
  413: "too_large",
  426: "old_client",
  429: "rate_limited",
};

/** Route middleware, put before supabaseAuth(): it reads the user after the handler ran. */
export function trackLiveFailures(action: LiveApiAction): MiddlewareHandler {
  return async (c, next) => {
    await next();
    const status = c.res.status;
    const user = c.var.user;
    if (status < 400 || !user) return;
    trackLiveApiError({ userId: user.id, action, reason: c.var.liveFailReason ?? STATUS_REASONS[status] ?? "failed", status });
  };
}
