// middleware/auth.ts
import type { Context, MiddlewareHandler, Next } from "hono";
import { setCookie } from "hono/cookie";
import { reportError } from "@repo/sentry";
import { createReportThrottle, errorFingerprint } from "@repo/sentry/throttle";
import { createRequestClient, type RequestClient } from "@repo/supabase/request-client";

// GoTrue failures repeat on every request while it is down.
const allowAuthReport = createReportThrottle({ intervalMs: 60 * 60_000 });

declare module "hono" {
  interface ContextVariableMap {
    supabase: RequestClient;
    user: {
      id: string;
      email?: string;
      [key: string]: any;
    } | null;
  }
}

/**
 * Get the Supabase client from context
 * Must be used after supabaseMiddleware() has been applied
 */
export const getSupabase = (c: Context) => {
  return c.get("supabase");
};

/**
 * Supabase SSR Middleware
 *
 * Creates a per-request Supabase client with cookie and Authorization header
 * handling. This middleware should be applied before routes that need Supabase.
 *
 * Handles authentication from:
 * - Authorization: Bearer <token> headers
 * - Cookies (for SSR)
 *
 * Usage:
 * ```typescript
 * app.use("/api/*", supabaseMiddleware());
 * ```
 */
export const supabaseMiddleware = (): MiddlewareHandler => {
  return async (c, next) => {
    const supabase = createRequestClient({
      cookieHeader: c.req.header("Cookie"),
      authorizationHeader: c.req.header("Authorization"),
      // Same shape, two declarations: @supabase/ssr's options type is
      // cookie's SerializeOptions, hono's is its own copy of the same fields.
      setCookie: (name, value, options) => setCookie(c, name, value, options as Parameters<typeof setCookie>[3]),
    });

    c.set("supabase", supabase);

    await next();
  };
};

/**
 * Authentication Middleware
 * 
 * Verifies that the user is authenticated and sets the user in context.
 * Must be used after supabaseMiddleware().
 * 
 * Works with both Authorization headers and cookies.
 * 
 * Usage:
 * ```typescript
 * app.post("/api/clips/sync", supabaseMiddleware(), supabaseAuth(), async (c) => {
 *   const user = c.get("user");
 *   // user is guaranteed to exist here
 * });
 * ```
 */
export const supabaseAuth = (): MiddlewareHandler => {
  return async (c: Context, next: Next) => {
    const supabase = c.get("supabase");

    if (!supabase) {
      return c.json(
        {
          error: "Internal server error",
          message: "Internal server error",
        },
        500
      );
    }

    try {
      // Get user - SSR client will automatically use Authorization header or cookies
      const {
        data: { user },
        error,
      } = await supabase.auth.getUser();

      if (error) {
        console.warn("[auth] getUser failed:", error.status, error.code);
        // A missing, expired or forged token is an expected 401. GoTrue itself
        // failing (5xx or no answer) is a 503, reported once an hour: a 401
        // would count toward the IP block for every user on a shared IP (SWIRL-409).
        if (!error.status || error.status >= 500) {
          if (allowAuthReport(errorFingerprint(error))) reportError(error, "auth: get user", { status: error.status });
          return c.json(
            {
              error: "Service unavailable",
              message: "Sign-in check is unavailable, try again shortly",
            },
            503
          );
        }
        return c.json(
          {
            error: "Unauthorized",
            message: "Please sign in to access this resource",
          },
          401
        );
      }

      if (!user) {
        return c.json(
          {
            error: "Unauthorized",
            message: "Please sign in to access this resource",
          },
          401
        );
      }

      // Set user in context
      c.set("user", user);

      await next();
    } catch (error) {
      // Answered here with its own body; the report keeps an auth middleware
      // that throws on every request from looking like silence in Sentry.
      reportError(error, "auth.middleware");
      return c.json(
        {
          error: "Authentication failed",
          message: "Unable to verify authentication",
        },
        500
      );
    }
  };
};
