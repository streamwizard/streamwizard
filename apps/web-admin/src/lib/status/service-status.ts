import { UPTIME_PERIODS, queryProbeCommits, queryProbeLastUp, queryProbeLatest, queryProbeUptime, type ProbeLatest, type ProbeUptime, type UptimePeriod } from "@repo/metrics";
import { appOfReadyProbe, isReadyProbe } from "@repo/alerting/probes";
import { softReader } from "@/lib/soft-reader";
import { serviceName, stateOf, type ServiceState, type ServiceStatus, type StatusAnswer } from "./status-model";

/** What needs a look comes first. */
const ORDER: Record<ServiceState, number> = { down: 0, "not-ready": 1, unknown: 2, up: 3 };

/** Everything alert-worker checks: how it is now and how it did. */
export async function readServiceStatus(now = Date.now()): Promise<StatusAnswer> {
  const { soft, failed } = softReader("status");
  const periods = Object.keys(UPTIME_PERIODS) as UptimePeriod[];
  const [latest, commits, ...uptimes] = await Promise.all([
    soft("latest checks", () => queryProbeLatest(), null),
    soft("commits", () => queryProbeCommits(), {} as Record<string, string>),
    ...periods.map((period) => soft(`uptime ${period}`, () => queryProbeUptime(period, now), {} as Record<string, ProbeUptime>)),
  ]);

  // An app's own answer on whether it is ready is part of its card, not a service.
  const checks = latest?.filter(({ probe }) => !isReadyProbe(probe)) ?? null;
  const readyChecks = new Map(latest?.flatMap((check) => (isReadyProbe(check.probe) ? [[appOfReadyProbe(check.probe), check] as const] : [])));

  const isUp = (check: ProbeLatest) => stateOf(check, now) === "up";
  const lastUp = checks === null || checks.every(isUp) ? {} : await soft("last up", () => queryProbeLastUp(), {} as Record<string, string>);

  const services = checks?.map((check): ServiceStatus => {
    const { probe, ok, latencyMs, checkedAt } = check;
    return {
      id: probe,
      ...serviceName(probe),
      // The Discord bot says it in the same answer.
      state: stateOf(check, now, readyChecks.get(probe) ?? check),
      latencyMs,
      checkedAt,
      lastUpAt: ok ? checkedAt : (lastUp[probe] ?? null),
      commit: commits[probe] ?? null,
      uptime: Object.fromEntries(periods.map((period, i) => [period, uptimes[i]![probe] ?? null])) as ServiceStatus["uptime"],
    };
  });
  return {
    services: services?.sort((a, b) => ORDER[a.state] - ORDER[b.state] || a.name.localeCompare(b.name)) ?? null,
    incomplete: failed.length > 0,
  };
}
