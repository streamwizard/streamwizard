import { Point } from "@influxdata/influxdb-client";
import { BUCKETS } from "./buckets";
import { pushPoint } from "./influx-client";

// A failed /api/live call of the StreamWizard Live app (SWIRL-498), so staff
// see it next to the user's diagnostics bundle. Codes only: no body, no IP.

export type LiveApiAction = "create" | "renew" | "end" | "cloud_obs_start" | "regions" | "keys" | "diagnostics";

export interface LiveApiError {
  userId: string;
  action: LiveApiAction;
  /** The route's reason code, e.g. invalid_key, rate_limited, no_access, failed. */
  reason: string;
  /** HTTP status of the answer. */
  status: number;
}

export function liveApiErrorPoint(e: LiveApiError): Point {
  return new Point("live_api_error")
    .tag("user_id", e.userId)
    .tag("action", e.action)
    .tag("reason", e.reason)
    .tag("status", String(e.status))
    .intField("count", 1);
}

export function trackLiveApiError(e: LiveApiError): void {
  pushPoint(liveApiErrorPoint(e), BUCKETS.restApi);
}
