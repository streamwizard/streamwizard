import { Point } from "@influxdata/influxdb-client";
import { BUCKETS } from "./buckets";
import { pushPoint } from "./influx-client";

/** What the StreamWizard Live app asked rest-api for (`/api/live/*`). */
export type LiveApiAction = "create" | "renew" | "end" | "cloud_obs_start" | "regions" | "keys" | "diagnostics";

/** One failed call of a signed-in user, so staff see it next to the diagnostics the app sent in. */
export interface LiveApiError {
  userId: string;
  action: LiveApiAction;
  /** A code from the route, such as invalid_key or no_access. Never text from the request. */
  reason: string;
  /** HTTP status of the answer. */
  status: number;
}

export function liveApiErrorPoint({ userId, action, reason, status }: LiveApiError): Point {
  return new Point("live_api_error")
    .tag("user_id", userId)
    .tag("action", action)
    .tag("reason", reason)
    .tag("status", String(status))
    .intField("count", 1);
}

export function trackLiveApiError(error: LiveApiError): void {
  pushPoint(liveApiErrorPoint(error), BUCKETS.restApi);
}
