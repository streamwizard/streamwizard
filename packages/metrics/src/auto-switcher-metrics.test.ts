import { expect, spyOn, test } from "bun:test";
import { trackAutoSwitcherDecision } from "./auto-switcher-metrics";
import * as influx from "./influx-client";

test("a decision is one point: codes as tags, the texts it has as fields, at the moment it was made", () => {
  const written = spyOn(influx, "pushPoint").mockImplementation(() => {});
  trackAutoSwitcherDecision({
    userId: "user-1",
    at: 1_766_000_000_000,
    outcome: "failed",
    reason: "low_bitrate",
    fromScene: "Live",
    toScene: "BRB",
    detail: null,
    error: "timeout",
    sessionId: "s1",
  });
  const [[point, bucket]] = written.mock.calls as [[Parameters<typeof influx.pushPoint>[0], string]];
  expect(bucket).toBe("auto-switcher");
  expect(point.toLineProtocol()).toBe(
    `auto_switcher_decision,outcome=failed,reason=low_bitrate,user_id=user-1 count=1i,error="timeout",from_scene="Live",session_id="s1",to_scene="BRB" 1766000000000000000`,
  );
});
