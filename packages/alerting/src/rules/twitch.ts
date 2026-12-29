import { queryTwitchFailures, queryTwitchLowestRemaining } from "@repo/metrics";
import type { AlertRule, Breach, RuleOverrides } from "../types";
import { customRule } from "./builders";
import { TWITCH_ERROR_MIN_CALLS, TWITCH_ERROR_RATE_PCT, TWITCH_RATE_LIMIT_CRIT, TWITCH_RATE_LIMIT_WARN } from "./thresholds";

/** The bucket every service shares. "twitch-client" stands for the streamers' own ones. */
const SHARED_BUCKET = "twitch-app";

/** The calls we make to Twitch's API. */
export function twitchRules(overrides: RuleOverrides): AlertRule[] {
  return [
    customRule(
      {
        id: "twitch.rate_limit_low",
        title: "Twitch rate limit almost used up",
        // A bucket is full again within a minute, so one busy moment is over by then.
        forTicks: 3,
        envs: ["prod", "staging"],
        warn: { default: TWITCH_RATE_LIMIT_WARN, unit: "points left", direction: "below" },
        crit: { default: TWITCH_RATE_LIMIT_CRIT, unit: "points left", direction: "below" },
        async evaluate(_ctx, t) {
          const breaches: Breach[] = [];
          for (const { bucket, remaining } of await queryTwitchLowestRemaining("1m")) {
            const shared = bucket === SHARED_BUCKET;
            // One streamer's bucket only stops that streamer's calls.
            const critical = shared && remaining < t.crit;
            if (!critical && remaining >= t.warn) continue;
            breaches.push({
              entityId: bucket,
              severity: critical ? "crit" : "warn",
              value: remaining,
              message: shared
                ? `The shared Twitch rate limit is down to ${remaining} points. At 0, calls from every service fail`
                : `A streamer's own Twitch rate limit is down to ${remaining} points. At 0, calls for that streamer fail`,
            });
          }
          return breaches;
        },
      },
      overrides,
    ),
    customRule(
      {
        id: "twitch.error_rate",
        title: "Twitch API failing",
        forTicks: 2,
        envs: ["prod", "staging"],
        warn: { default: TWITCH_ERROR_RATE_PCT, unit: "%", direction: "above" },
        async evaluate(_ctx, t) {
          const { calls, failed } = await queryTwitchFailures("10m");
          if (calls < TWITCH_ERROR_MIN_CALLS) return [];
          const rate = (failed / calls) * 100;
          if (rate <= t.warn) return [];
          return [
            {
              entityId: "",
              severity: "warn",
              value: rate,
              message: `${rate.toFixed(1)}% of our calls to Twitch got a server error or no answer (${failed}/${calls} in 10m)`,
            },
          ];
        },
      },
      overrides,
    ),
  ];
}
