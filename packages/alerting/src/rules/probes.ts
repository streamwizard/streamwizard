import type { AlertRule, RuleOverrides } from "../types";
import { alertConfig } from "../config";
import { DOMAIN_NAMES } from "../domain-registration";
import type { Expiry } from "../expiry";
import { appOfReadyProbe, checkDomainExpiry, checkSslExpiry, DISCORD_BOT_PROBE, isReadyProbe, SSL_HOSTNAMES } from "../probes";
import type { Breach } from "../types";
import {
  DISCORD_DISCONNECTED_MIN,
  DOMAIN_CRIT_DAYS,
  DOMAIN_WARN_DAYS,
  NODE_SILENT_AFTER_MS,
  SSL_CRIT_DAYS,
  SSL_WARN_DAYS,
} from "./thresholds";
import {
  customRule,
  probeRule,
} from "./builders";
import { NoDataError } from "./no-data";

let saidBotNotProbed = false;

/** Ticks that take at least this long, within what the rules page can set. */
const ticksFor = (seconds: number) => Math.min(10, Math.ceil(seconds / alertConfig.tickSeconds));

interface ExpiryRule {
  id: string;
  title: string;
  /** Comes before the hostname in the message. */
  what: string;
  hostnames: readonly string[];
  check: (now: Date) => Promise<Expiry[]>;
  warnDays: number;
  critDays: number;
}

/** Warns some days before something of a hostname runs out. */
function expiryRule({ id, title, what, hostnames, check, warnDays, critDays }: ExpiryRule, overrides: RuleOverrides): AlertRule {
  return customRule(
    {
      id,
      title,
      forTicks: 1,
      envs: ["prod"],
      warn: { default: warnDays, unit: "days", direction: "below" },
      crit: { default: critDays, unit: "days", direction: "below" },
      async evaluate(ctx, t) {
        const known = await check(ctx.now);
        if (known.length === 0) throw new NoDataError("no expiry date could be read yet");
        const breaches: Breach[] = [];
        for (const { hostname, daysRemaining } of known) {
          if (daysRemaining >= t.warn) continue;
          breaches.push({
            entityId: hostname,
            severity: daysRemaining < t.crit ? "crit" : "warn",
            value: daysRemaining,
            message: `${what} ${hostname} expires in ${daysRemaining.toFixed(1)} days`,
          });
        }
        return breaches;
      },
      // Right after a restart a date may not have been read yet.
      async withoutData(ctx, openEntityIds) {
        const read = new Set((await check(ctx.now)).map((known) => known.hostname));
        return openEntityIds.filter((entityId) => !read.has(entityId) && hostnames.includes(entityId));
      },
    },
    overrides,
  );
}

/** Synthetic probe rules. */
export function probeRules(overrides: RuleOverrides): AlertRule[] {
  return [
    // Probes
    probeRule(
      {
        id: "probe.fail",
        title: "Black-box probe failing",
        forTicks: 2,
        match: (id) => !id.startsWith("obs-node:") && !id.startsWith("ingest-node:") && !id.startsWith("mesh:") && !isReadyProbe(id),
        severity: (_id, alertEnv) => (alertEnv === "prod" ? "crit" : "warn"),
      },
      overrides,
    ),
    // The process can answer its health check while its connection to Discord
    // is gone. A bot that doesn't answer at all is probe.fail's.
    customRule(
      {
        id: "probe.discord_disconnected",
        title: "Discord bot lost its connection",
        forTicks: ticksFor(DISCORD_DISCONNECTED_MIN * 60),
        envs: ["prod", "staging"],
        async evaluate(ctx) {
          const bot = ctx.probeResults.get(DISCORD_BOT_PROBE);
          if (!bot && !saidBotNotProbed) {
            console.log("[alerting] probe.discord_disconnected is not configured: it needs DISCORD_BOT_HEALTH_URL");
            saidBotNotProbed = true;
          }
          if (bot?.ready !== false) return [];
          return [
            {
              entityId: DISCORD_BOT_PROBE,
              severity: ctx.env === "prod" ? "crit" : "warn",
              message: "The Discord bot is running but not connected to Discord: commands, tickets and roles don't work until it is",
            },
          ];
        },
        async withoutData(ctx, openEntityIds) {
          const bot = ctx.probeResults.get(DISCORD_BOT_PROBE);
          return bot && bot.ready === undefined ? [...openEntityIds] : [];
        },
      },
      overrides,
    ),
    // A web app can run while it reaches nothing. An app that doesn't answer
    // at all is probe.fail's, and so is a service that is down for everybody.
    // That is why this one only warns.
    customRule(
      {
        id: "probe.app_not_ready",
        title: "Web app can't reach a service",
        forTicks: 2,
        envs: ["prod", "staging"],
        async evaluate(ctx) {
          return [...ctx.probeResults.values()].flatMap(({ id, ready, unreachable = [] }): Breach[] => {
            if (!isReadyProbe(id) || ready !== false) return [];
            const app = appOfReadyProbe(id);
            return [{ entityId: app, severity: "warn", message: `${app} runs, but can't reach ${unreachable.join(" and ") || "what it needs"}` }];
          });
        },
        async withoutData(ctx, openEntityIds) {
          const silent = [...ctx.probeResults.values()].filter(({ id, ready }) => isReadyProbe(id) && ready === undefined);
          return openEntityIds.filter((app) => silent.some(({ id }) => appOfReadyProbe(id) === app));
        },
      },
      overrides,
    ),
    // The NetBird control plane is a pilot that no production node relies on
    // yet, so it only warns. Probes run only when NETBIRD_URL is set.
    probeRule(
      {
        id: "mesh.down",
        title: "NetBird mesh unreachable",
        forTicks: 2,
        match: (id) => id.startsWith("mesh:"),
        severity: () => "warn",
      },
      overrides,
    ),
    probeRule(
      {
        id: "probe.node_unreachable",
        title: "Node health endpoint unreachable",
        // Deliberately slower than the *_silent absence rules (NODE_SILENT_AFTER_MS
        // = 45s): a fully-down node must be caught by the crit silence path,
        // with the engine suppressing this probe before it can fire a redundant
        // warn (see suppressRedundantNodeAlerts). That only holds if this rule
        // needs MORE consecutive ticks than silence needs to start breaching —
        // worst case, a node dies just after a tick, so silence first breaches
        // ceil(45s/tick)+1 ticks later while this probe has been failing since
        // tick one. forTicks therefore derives from the tick length: 4 at the
        // 15s default, 2 at the 60s production setting. A node that serves
        // metrics but whose health endpoint is down still fires here, one tick
        // after the suppression window would have engaged.
        forTicks: Math.min(10, ticksFor(NODE_SILENT_AFTER_MS / 1000) + 1),
        envs: ["prod", "staging"],
        match: (id) => id.startsWith("obs-node:") || id.startsWith("ingest-node:"),
        severity: () => "warn", // the *_silent absence rules own the crit path
      },
      overrides,
    ),
    expiryRule(
      {
        id: "probe.ssl_expiry",
        title: "TLS certificate expiring",
        what: "Certificate for",
        hostnames: SSL_HOSTNAMES,
        check: checkSslExpiry,
        warnDays: SSL_WARN_DAYS,
        critDays: SSL_CRIT_DAYS,
      },
      overrides,
    ),
    // Off in one go: the site, the overlays, mail and every other subdomain.
    expiryRule(
      {
        id: "probe.domain_expiry",
        title: "Domain name expiring",
        what: "Registration of",
        hostnames: DOMAIN_NAMES,
        check: checkDomainExpiry,
        warnDays: DOMAIN_WARN_DAYS,
        critDays: DOMAIN_CRIT_DAYS,
      },
      overrides,
    ),
  ];
}
