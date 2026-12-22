import { describe, expect, test } from "bun:test";
import { AuthApiError, AuthRetryableFetchError, AuthSessionMissingError, AuthUnknownError } from "@supabase/supabase-js";
import { isAuthOutage } from "./auth-outage";

describe("isAuthOutage", () => {
  test("no answer, a gateway error, a rate limit or a server error is an outage", () => {
    expect(isAuthOutage(new AuthRetryableFetchError("fetch failed", 0))).toBe(true);
    expect(isAuthOutage(new AuthRetryableFetchError("Service Unavailable", 503))).toBe(true);
    expect(isAuthOutage(new AuthUnknownError("Unexpected token <", null))).toBe(true);
    expect(isAuthOutage(new AuthApiError("Database error", 500, "unexpected_failure"))).toBe(true);
    expect(isAuthOutage(new AuthApiError("Too many requests", 429, "over_request_rate_limit"))).toBe(true);
  });

  test("an answer that refuses the session is not", () => {
    expect(isAuthOutage(new AuthSessionMissingError())).toBe(false);
    expect(isAuthOutage(new AuthApiError("Invalid Refresh Token", 400, "refresh_token_not_found"))).toBe(false);
    expect(isAuthOutage(new AuthApiError("Session does not exist", 403, "session_not_found"))).toBe(false);
    expect(isAuthOutage(null)).toBe(false);
    expect(isAuthOutage(undefined)).toBe(false);
  });
});
