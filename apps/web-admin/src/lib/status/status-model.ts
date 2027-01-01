import type { ProbeLatest, ProbeUptime, UptimePeriod } from "@repo/metrics";

// What the status page shows, safe in the browser: no queries in here.

/** "not-ready": it runs, but says it can't reach something it needs. "unknown": it wasn't checked lately, so nobody knows how it is. */
export type ServiceState = "up" | "not-ready" | "down" | "unknown";
export type ServiceGroup = "Services" | "Nodes" | "NetBird";

export interface ServiceStatus {
  id: string;
  name: string;
  group: ServiceGroup;
  state: ServiceState;
  latencyMs: number;
  checkedAt: string;
  /** When it last answered well. Null when that was more than 30 days ago, or couldn't be read. */
  lastUpAt: string | null;
  /** The commit it runs, for a service that says so. */
  commit: string | null;
  /** Null for a period that couldn't be read or had no checks. */
  uptime: Record<UptimePeriod, ProbeUptime | null>;
}

export interface StatusAnswer {
  /** Null when they couldn't be read. */
  services: ServiceStatus[] | null;
  incomplete: boolean;
}

/** alert-worker checks at least once a minute, so this is many missed checks in a row. */
export const STALE_AFTER_MS = 10 * 60_000;

/** False too when the time can't be read. */
const isRecent = (checkedAt: string, now: number): boolean => now - Date.parse(checkedAt) <= STALE_AFTER_MS;

/** `readiness` is the check that asks whether the service reaches what it needs. One that is old, or didn't say, changes nothing. */
export function stateOf(
  { ok, checkedAt }: Pick<ProbeLatest, "ok" | "checkedAt">,
  now: number,
  readiness?: Pick<ProbeLatest, "ready" | "checkedAt">,
): ServiceState {
  if (!isRecent(checkedAt, now)) return "unknown";
  if (!ok) return "down";
  return readiness?.ready === false && isRecent(readiness.checkedAt, now) ? "not-ready" : "up";
}

const NAMES: Record<string, string> = {
  site: "Website",
  overlay: "Overlays",
  "web-admin": "Web admin",
  supabase: "Supabase",
  influxdb: "InfluxDB",
  "discord-bot": "Discord bot",
  "streamwizard-bot": "Twitch bot",
  "obs-auto-switcher": "OBS auto switcher",
  "rest-api": "rest-api",
  "ws-server": "ws-server",
};

/** The name of a check on the page, from the fixed id alert-worker gives it. */
export function serviceName(id: string): { name: string; group: ServiceGroup } {
  const [kind, ...rest] = id.split(":");
  const name = rest.join(":");
  if (kind === "obs-node") return { name: `${name} (OBS)`, group: "Nodes" };
  if (kind === "ingest-node") return { name: `${name} (ingest)`, group: "Nodes" };
  if (kind === "mesh") return { name, group: "NetBird" };
  return { name: NAMES[id] ?? id, group: "Services" };
}

/** Rounded down: 99.996% isn't 100%, there was a failed check in it. */
export function uptimeText(share: number | null | undefined): string {
  if (share == null) return "—";
  return `${(Math.floor(share * 10_000 + 1e-6) / 100).toFixed(share === 1 ? 0 : 2)}%`;
}
