import { RelativeTime } from "@/components/shared/nodes/fleet-cells";
import { StatCard } from "@/components/shared/stat-card";
import type { AlertWorkerStatus } from "@/lib/monitor/alert-worker";

/** When alert-worker last checked the rules. Red when alerts can be missed. */
export function LastCheckCard({ status }: { status: AlertWorkerStatus }) {
  if (status === "not_configured") {
    return <StatCard title="Last check" value="—" description="Set ALERT_WORKER_HEALTH_URL to see it here" />;
  }
  if (status === "unreachable") {
    return <StatCard title="Last check" value="No answer" tone="danger" description="Couldn't reach alert-worker. New alerts may be missing" />;
  }
  const { ok, lastPassAt, lastPassOk } = status;
  return (
    <StatCard
      title="Last check"
      value={lastPassAt ? <RelativeTime iso={lastPassAt} /> : "None yet"}
      tone={!ok ? "danger" : lastPassOk === false ? "warning" : "default"}
      description={
        !ok
          ? "alert-worker is stuck. New alerts are missing"
          : lastPassOk === false
            ? "That check failed. The next one tries again"
            : lastPassAt
              ? "alert-worker went through all rules"
              : "alert-worker just started"
      }
    />
  );
}
