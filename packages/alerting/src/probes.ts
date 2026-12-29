import { connect as tlsConnect } from "node:tls";
import { alertConfig } from "./config";
import { probeHttp, type ProbeTarget } from "./http-probe";
import { SSL_WARN_DAYS } from "./rules/thresholds";
import { DOMAIN_NAMES, readDomainExpiry } from "./domain-registration";
import { createExpiryCheck, daysUntil } from "./expiry";
import { probeStun } from "./stun";
import type { Env, ProbeResult, Registry } from "./types";

// Synthetic (black-box) probes, run once per env per tick. Probe ids are
// stable strings — probe rules in rules.ts reference them and they become
// alert_state entity ids.

const PROBE_TIMEOUT_MS = 10_000;

/** The ws-server /health endpoint is plain HTTP on the same host/port the
 * websocket URL points at: ws(s)://host[/ws] → http(s)://host/health. */
function wsServerHealthUrl(): string | undefined {
  const wsUrl = alertConfig.wsServerUrl;
  if (!wsUrl) return undefined;
  const base = wsUrl.replace(/^ws/, "http").replace(/\/ws\/?$/, "").replace(/\/$/, "");
  return `${base}/health`;
}

const stripSlash = (url: string) => url.replace(/\/$/, "");

/** A target only when its URL is configured. */
const optionalTarget = (id: string, url: string | undefined, options: Partial<ProbeTarget> = {}): ProbeTarget[] =>
  url ? [{ id, url, ...options }] : [];

export const DISCORD_BOT_PROBE = "discord-bot";

/** Asks a web app itself, on another address than its health: does it reach what it needs? */
const READY_SUFFIX = ":ready";
export const isReadyProbe = (probeId: string): boolean => probeId.endsWith(READY_SUFFIX);
export const appOfReadyProbe = (probeId: string): string => probeId.slice(0, -READY_SUFFIX.length);

const appTargets = (id: string, healthUrl: string): ProbeTarget[] => [
  { id, url: healthUrl },
  { id: `${id}${READY_SUFFIX}`, url: `${stripSlash(healthUrl)}/ready`, saysReady: true },
];

/** Every HTTP probe target for one env, before the registry's fleet nodes.
 * The web apps are probed on their /api/health routes, which answer without
 * a session, rather than on a rendered page. */
export function publicTargets(alertEnv: Env): ProbeTarget[] {
  const overlay = alertConfig.overlayUrl;
  const serviceTargets: ProbeTarget[] = [
    ...optionalTarget("rest-api", alertConfig.streamwizardApiUrl && `${stripSlash(alertConfig.streamwizardApiUrl)}/health`),
    ...optionalTarget("ws-server", wsServerHealthUrl()),
    // The bots answer on their own /health; probe.fail covers them like any
    // other target.
    ...optionalTarget(DISCORD_BOT_PROBE, alertConfig.discordBotHealthUrl, { saysReady: true }),
    ...optionalTarget("obs-auto-switcher", alertConfig.obsAutoSwitcherHealthUrl),
    ...optionalTarget("streamwizard-bot", alertConfig.streamwizardBotHealthUrl),
  ];
  switch (alertEnv) {
    case "prod":
      return [
        ...appTargets("site", "https://streamwizard.org/api/health"),
        { id: "overlay", url: "https://overlay.streamwizard.org/api/health" },
        ...appTargets("web-admin", alertConfig.webAdminHealthUrl ?? "https://admin.streamwizard.org/api/health"),
        ...serviceTargets,
      ];
    case "staging":
      return [
        ...appTargets("site", "https://staging.streamwizard.org/api/health"),
        ...optionalTarget("overlay", overlay && `${stripSlash(overlay)}/api/health`),
        ...appTargets("web-admin", alertConfig.webAdminHealthUrl ?? "https://admin-staging.streamwizard.org/api/health"),
        ...serviceTargets,
      ];
    case "dev":
      return serviceTargets;
  }
}

/** Fleet nodes from the registry: OBS nodes expose /health on api_url, ingest
 * boxes on port 8090 over the tailnet. A node answers its own health check,
 * so a redirect is not followed and counts as down. An ingest node that sends
 * its health itself (`reportsHealth`, by id) has no such port: the rule
 * ingest.node_silent goes by its messages. */
export function fleetTargets(
  registry: Pick<Registry, "obsNodes" | "ingestNodes">,
  reportsHealth: ReadonlySet<string> = new Set(),
): ProbeTarget[] {
  const targets: ProbeTarget[] = [];
  for (const node of registry.obsNodes) {
    if (node.status !== "linked" || node.maintenance || !node.apiUrl) continue;
    targets.push({ id: `obs-node:${node.name}`, url: `${stripSlash(node.apiUrl)}/health`, redirect: "manual" });
  }
  for (const node of registry.ingestNodes) {
    if (node.status !== "linked" || node.maintenance || !node.tailscaleIp || reportsHealth.has(node.id)) continue;
    targets.push({ id: `ingest-node:${node.name}`, url: `http://${node.tailscaleIp}:8090/health`, redirect: "manual" });
  }
  return targets;
}

// --- Self-hosted NetBird (the "mesh") ---

const NETBIRD_STUN_PORT = 3478;

/** HTTPS targets of the NetBird control plane, when NETBIRD_URL is set: the
 * dashboard must load, and the MCP endpoint must answer 401 to an anonymous
 * caller (any other status means the server or its auth is broken). */
export function meshTargets(): ProbeTarget[] {
  const base = alertConfig.netbirdUrl && stripSlash(alertConfig.netbirdUrl);
  if (!base) return [];
  return [
    { id: "mesh:dashboard", url: `${base}/` },
    { id: "mesh:mcp", url: `${base}/api/mcp`, expectStatus: 401 },
  ];
}

/** The STUN port and the TLS certificate of the NetBird host. The certificate
 * counts as down once it has fewer than SSL_WARN_DAYS left. */
async function meshExtraProbes(): Promise<ProbeResult[]> {
  if (!alertConfig.netbirdUrl) return [];
  const hostname = new URL(alertConfig.netbirdUrl).hostname;
  const tls = async (): Promise<ProbeResult> => {
    const started = performance.now();
    try {
      const daysRemaining = daysUntil(await readCertificateExpiry(hostname), Date.now());
      const ok = daysRemaining >= SSL_WARN_DAYS;
      return {
        id: "mesh:tls",
        ok,
        error: ok ? undefined : `certificate expires in ${daysRemaining.toFixed(1)} days`,
        latencyMs: performance.now() - started,
      };
    } catch (err) {
      return {
        id: "mesh:tls",
        ok: false,
        error: err instanceof Error ? err.message : String(err),
        latencyMs: performance.now() - started,
      };
    }
  };
  return Promise.all([probeStun("mesh:stun", hostname, NETBIRD_STUN_PORT, PROBE_TIMEOUT_MS), tls()]);
}

/** `reportsHealth`: the ingest nodes that aren't probed, see fleetTargets. */
export async function runProbes(
  alertEnv: Env,
  registry: Registry,
  reportsHealth: ReadonlySet<string>,
): Promise<Map<string, ProbeResult>> {
  const targets: ProbeTarget[] = [...publicTargets(alertEnv)];

  // This deployment's own backing services. Supabase is deliberately NOT an
  // HTTP target here: the old /rest/v1/ probe sent no apikey, always got a
  // 401, and okBelowStatus scored that healthy. The engine now derives the
  // "supabase" probe result from whether the tick snapshot RPC succeeded and
  // injects it into this map — same id, so alert_state entity ids are stable.
  targets.push({ id: "influxdb", url: `${alertConfig.influxdbUrl.replace(/\/$/, "")}/health` });

  targets.push(...fleetTargets(registry, reportsHealth), ...meshTargets());

  const [results, meshResults] = await Promise.all([
    Promise.all(targets.map((target) => probeHttp(target, PROBE_TIMEOUT_MS))),
    meshExtraProbes(),
  ]);
  results.push(...meshResults);
  return new Map(results.map((r) => [r.id, r]));
}

// --- Expiry of certificates (hourly) and domain names (daily) ---

/** When the TLS certificate of a host ends, in ms. */
function readCertificateExpiry(hostname: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const socket = tlsConnect({ host: hostname, port: 443, servername: hostname, timeout: PROBE_TIMEOUT_MS }, () => {
      const cert = socket.getPeerCertificate();
      socket.end();
      if (!cert || !cert.valid_to) {
        reject(new Error(`No certificate returned for ${hostname}`));
        return;
      }
      resolve(new Date(cert.valid_to).getTime());
    });
    socket.on("error", reject);
    socket.on("timeout", () => {
      socket.destroy();
      reject(new Error(`TLS handshake with ${hostname} timed out`));
    });
  });
}

/** Every public hostname that people or our own apps open over HTTPS. The repo is public:
 *  only names that are in it already. */
export const SSL_HOSTNAMES = [
  "streamwizard.org",
  "admin.streamwizard.org",
  "cdn.streamwizard.org",
  "discord.streamwizard.org",
  "docs.streamwizard.org",
  "overlay.streamwizard.org",
  "ws.streamwizard.org",
  "staging.streamwizard.org",
  "admin-staging.streamwizard.org",
];

export const checkSslExpiry = createExpiryCheck({ hostnames: SSL_HOSTNAMES, readExpiry: readCertificateExpiry });

export const checkDomainExpiry = createExpiryCheck({
  hostnames: DOMAIN_NAMES,
  readExpiry: (domain) => readDomainExpiry(domain, PROBE_TIMEOUT_MS),
  refreshMs: 24 * 60 * 60_000,
});
