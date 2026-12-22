import { Point } from "@influxdata/influxdb-client";
import { BUCKETS } from "./buckets";
import { pushPoint } from "./influx-client";

// Auto switcher counters, written by obs-auto-switcher itself and by rest-api
// for the new switcher; the service tag is the same for both. Cardinality is
// bounded: a handful of event kinds x switch reasons, never tagged by user.
export function trackAutoSwitcherEvent(
  event: "switch" | "switch_failed" | "auto_stop" | "feed_reconnect" | "config_push",
  reason?: string,
): void {
  const point = new Point("auto_switcher")
    .tag("service", "obs-auto-switcher")
    .tag("event", event)
    .intField("count", 1);
  if (reason !== undefined) {
    point.tag("reason", reason);
  }
  pushPoint(point, BUCKETS.autoSwitcher);
}

type AutoSwitcherDecisionOutcome = "switched" | "failed" | "skipped" | "dry_run";

/** One decision of the switcher for one user (SWIRL-498). Text fields are redacted by the caller. */
export interface AutoSwitcherDecision {
  userId: string;
  /** Epoch ms of the decision. */
  at: number;
  outcome: AutoSwitcherDecisionOutcome;
  reason: string;
  fromScene?: string | null;
  toScene?: string | null;
  detail?: string | null;
  error?: string | null;
  sessionId?: string | null;
}

/** auto_switcher_decision: tags user_id, outcome, reason; string fields only when present; count = 1. */
function autoSwitcherDecisionPoint(d: AutoSwitcherDecision): Point {
  const point = new Point("auto_switcher_decision")
    .tag("user_id", d.userId)
    .tag("outcome", d.outcome)
    .tag("reason", d.reason)
    .intField("count", 1)
    .timestamp(new Date(d.at));
  const strings = { from_scene: d.fromScene, to_scene: d.toScene, detail: d.detail, error: d.error, session_id: d.sessionId };
  for (const [key, value] of Object.entries(strings)) {
    if (value != null) point.stringField(key, value);
  }
  return point;
}

export function trackAutoSwitcherDecision(d: AutoSwitcherDecision): void {
  pushPoint(autoSwitcherDecisionPoint(d), BUCKETS.autoSwitcher);
}
