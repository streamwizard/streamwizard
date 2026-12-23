import { reportError } from "@repo/sentry";
import { createReportThrottle } from "@repo/sentry/throttle";

export const MISSING_KEY_LOG_INTERVAL_MS = 10 * 60_000;

const allowLog = createReportThrottle({ intervalMs: MISSING_KEY_LOG_INTERVAL_MS });
const allowReport = createReportThrottle({ intervalMs: Number.POSITIVE_INFINITY });

/**
 * Says that this service has no WS_SERVICE_SIGNING_JWK, so something it sends
 * goes nowhere: in Sentry once, and in the log every ten minutes for as long as
 * it keeps trying. Never happens in production, where a service doesn't start
 * without the key (serviceSigningJwkEnv in @repo/service-token).
 */
export function reportMissingKey(name: string, message: string): void {
  if (allowReport("key")) {
    reportError(new Error("WS_SERVICE_SIGNING_JWK is not set, so this service can't reach ws-server"), "ws-client.no-key", { first: name });
  }
  if (allowLog(name)) console.error(`[${name}] ${message}`);
}
