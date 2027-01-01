"use client";

import { Card, CardContent, CardHeader, CardTitle } from "@repo/ui";
import type { ProbeUptime, UptimePeriod } from "@repo/metrics";
import { MetricsUnavailable } from "@/components/shared/metrics-unavailable";
import { RelativeTime } from "@/components/shared/nodes/fleet-cells";
import { SectionHeading } from "@/components/shared/page/section-heading";
import { StatusIndicator, type IndicatorStatus } from "@/components/shared/status-indicator";
import { usePoll } from "@/hooks/use-poll";
import { uptimeText, type ServiceGroup, type ServiceState, type ServiceStatus, type StatusAnswer } from "@/lib/status/status-model";
import { cn } from "@/lib/utils";

const STATES: Record<ServiceState, { status: IndicatorStatus; label: string }> = {
  up: { status: "ok", label: "Up" },
  "not-ready": { status: "warn", label: "Not ready" },
  down: { status: "crit", label: "Down" },
  unknown: { status: "muted", label: "Unknown" },
};

const PERIODS: { period: UptimePeriod; label: string }[] = [
  { period: "24h", label: "24 hours" },
  { period: "7d", label: "7 days" },
  { period: "30d", label: "30 days" },
];

const GROUPS: ServiceGroup[] = ["Services", "Nodes", "NetBird"];

function partColor(share: number | null): string {
  if (share === null) return "bg-muted-foreground/20";
  if (share === 1) return "bg-emerald-500";
  return share >= 0.95 ? "bg-amber-500" : "bg-red-500";
}

/** One period as a row of parts, oldest first. The percentage says it in words. */
function UptimeBar({ label, uptime }: { label: string; uptime: ProbeUptime | null }) {
  return (
    <div className="grid grid-cols-[4rem_minmax(0,1fr)_4rem] items-center gap-2 text-xs">
      <span className="text-muted-foreground">{label}</span>
      <span className="flex h-4 gap-px" aria-hidden="true">
        {(uptime?.parts ?? [null]).map((share, i) => (
          <span key={i} title={share === null ? "Not checked" : uptimeText(share)} className={cn("flex-1 rounded-[1px]", partColor(share))} />
        ))}
      </span>
      <span className="text-right tabular-nums">{uptimeText(uptime?.share)}</span>
    </div>
  );
}

/** The commit a service runs. Services that were released together show the same one. */
function ServiceVersion({ commit }: { commit: string }) {
  return (
    <p className="text-xs text-muted-foreground">
      Version{" "}
      <a href={`https://github.com/streamwizard/streamwizard/commit/${commit}`} target="_blank" rel="noreferrer" className="font-mono underline-offset-2 hover:underline">
        {commit.slice(0, 7)}
      </a>
    </p>
  );
}

function ServiceCard({ service }: { service: ServiceStatus }) {
  const { status, label } = STATES[service.state];
  return (
    <Card className="gap-3 py-4">
      <CardHeader className="flex flex-row items-start justify-between gap-3 px-4">
        <CardTitle className="min-w-0 text-base break-words">{service.name}</CardTitle>
        <StatusIndicator status={status} label={label} className="shrink-0" />
      </CardHeader>
      <CardContent className="space-y-3 px-4">
        <div className="space-y-1.5">
          {PERIODS.map(({ period, label: name }) => (
            <UptimeBar key={period} label={name} uptime={service.uptime[period]} />
          ))}
        </div>
        {service.state === "not-ready" && <p className="text-xs">It runs, but can&apos;t reach something it needs.</p>}
        <p className="text-xs text-muted-foreground tabular-nums">
          {/* An old answer time says nothing about now. */}
          {service.state !== "unknown" && <>{Math.round(service.latencyMs)} ms · </>}
          Last check <RelativeTime iso={service.checkedAt} />
          {(service.state === "down" || service.state === "unknown") && (
            <>
              {" · "}
              {service.lastUpAt ? <>Last up <RelativeTime iso={service.lastUpAt} /></> : "Not up in the last 30 days"}
            </>
          )}
        </p>
        {service.commit && <ServiceVersion commit={service.commit} />}
      </CardContent>
    </Card>
  );
}

export function ServiceStatusGrid({ initial }: { initial: StatusAnswer }) {
  // Checks run at most a few times a minute, and this reads 30 days of them.
  const { data } = usePoll<StatusAnswer>("/api/metrics/status", { fallbackData: initial, atLeastMs: 60_000 });
  const services = data?.services ?? initial.services;

  if (services === null) return <MetricsUnavailable />;
  if (services.length === 0) {
    return <p className="text-sm text-muted-foreground">No checks saved yet. They show up here once alert-worker runs and can write to InfluxDB.</p>;
  }
  return (
    <div className="space-y-6">
      {services.every((service) => service.state === "unknown") && (
        <p className="text-sm text-amber-600 dark:text-amber-400">
          Nothing was checked in the last 10 minutes, so this page can&apos;t say how anything is now. Is alert-worker running?
        </p>
      )}
      {GROUPS.map((group) => {
        const inGroup = services.filter((service) => service.group === group);
        if (inGroup.length === 0) return null;
        return (
          <section key={group} className="space-y-3">
            <SectionHeading>{group}</SectionHeading>
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
              {inGroup.map((service) => (
                <ServiceCard key={service.id} service={service} />
              ))}
            </div>
          </section>
        );
      })}
    </div>
  );
}
