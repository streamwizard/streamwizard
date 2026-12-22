import { Point } from "@influxdata/influxdb-client";
import { BUCKETS } from "./buckets";
import { pushPoint } from "./influx-client";

/**
 * What can go wrong between writing a post and a visitor reading it.
 * - save_failed: a save that reached web-admin and wasn't stored
 * - save_conflict: one that lost to a save by someone else
 * - schedule_failed: a scheduled post that went back to a draft at its time
 * - refresh_missed: the site never confirmed that it refreshed its cached pages
 */
export type CmsEvent = "save_failed" | "save_conflict" | "schedule_failed" | "refresh_missed";

/** Only the event: never who did it, or on which post. */
export function cmsEventPoint(event: CmsEvent): Point {
  return new Point("cms_event").tag("event", event).intField("count", 1);
}

/** The bucket is named because web-admin has none of its own (it doesn't call initMetrics). */
export function trackCmsEvent(event: CmsEvent): void {
  pushPoint(cmsEventPoint(event), BUCKETS.restApi);
}
