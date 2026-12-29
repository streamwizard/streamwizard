import { UPTIME_PERIODS, queryProbeLatest, queryProbeUptime, type ProbeUptime, type UptimePeriod } from "@repo/metrics";
import { softReader } from "@/lib/soft-reader";
import { serviceName, stateOf, type ServiceState, type ServiceStatus, type StatusAnswer } from "./status-model";

/** What needs a look comes first. */
const ORDER: Record<ServiceState, number> = { down: 0, unknown: 1, up: 2 };

/** Everything alert-worker checks: how it is now and how it did. */
export async function readServiceStatus(now = Date.now()): Promise<StatusAnswer> {
  const { soft, failed } = softReader("status");
  const periods = Object.keys(UPTIME_PERIODS) as UptimePeriod[];
  const [latest, ...uptimes] = await Promise.all([
    soft("latest checks", () => queryProbeLatest(), null),
    ...periods.map((period) => soft(`uptime ${period}`, () => queryProbeUptime(period, now), {} as Record<string, ProbeUptime>)),
  ]);

  const services = latest?.map(({ probe, ok, latencyMs, checkedAt }): ServiceStatus => ({
    id: probe,
    ...serviceName(probe),
    state: stateOf(ok, checkedAt, now),
    latencyMs,
    checkedAt,
    uptime: Object.fromEntries(periods.map((period, i) => [period, uptimes[i]![probe] ?? null])) as ServiceStatus["uptime"],
  }));
  return {
    services: services?.sort((a, b) => ORDER[a.state] - ORDER[b.state] || a.name.localeCompare(b.name)) ?? null,
    incomplete: failed.length > 0,
  };
}
