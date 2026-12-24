import type { AlertRule, RuleOverrides } from "../types";
import { alertConfig } from "../config";
import { checkSslExpiry, DISCORD_BOT_PROBE, SSL_HOSTNAMES } from "../probes";
import type { Breach } from "../types";
import {
  DISCORD_DISCONNECTED_MIN,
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

/** Synthetic probe rules. */
export function probeRules(overrides: RuleOverrides): AlertRule[] {
  return [
    // Probes
    probeRule(
      {
        id: "probe.fail",
        title: "Black-box probe failing",
        forTicks: 2,
        match: (id) => !id.startsWith("obs-node:") && !id.startsWith("ingest-node:") && !id.startsWith("mesh:"),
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
    customRule(
      {
        id: "probe.ssl_expiry",
        title: "TLS certificate expiring",
        forTicks: 1,
        envs: ["prod"],
        warn: { default: SSL_WARN_DAYS, unit: "days", direction: "below" },
        crit: { default: SSL_CRIT_DAYS, unit: "days", direction: "below" },
        async evaluate(ctx, t) {
          const certs = await checkSslExpiry(ctx.now);
          if (certs.length === 0) throw new NoDataError("no certificate could be read yet");
          const breaches: Breach[] = [];
          for (const cert of certs) {
            if (cert.daysRemaining >= t.warn) continue;
            breaches.push({
              entityId: cert.hostname,
              severity: cert.daysRemaining < t.crit ? "crit" : "warn",
              value: cert.daysRemaining,
              message: `Certificate for ${cert.hostname} expires in ${cert.daysRemaining.toFixed(1)} days`,
            });
          }
          return breaches;
        },
        // Right after a restart a certificate may not have been read yet.
        async withoutData(ctx, openEntityIds) {
          const read = new Set((await checkSslExpiry(ctx.now)).map((cert) => cert.hostname));
          return openEntityIds.filter((id) => !read.has(id) && SSL_HOSTNAMES.includes(id));
        },
      },
      overrides,
    ),
  ];
}
