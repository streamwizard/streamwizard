import { alertWorkerHealthSchema, type AlertWorkerHealth } from "@repo/schemas/alert-worker-health";
import { env } from "@/lib/env";

/** How alert-worker is doing. Without it no alert fires, so "nothing is firing" only means something next to this. */
export type AlertWorkerStatus = AlertWorkerHealth | "not_configured" | "unreachable";

/** Asks alert-worker when it last checked the rules. Server-only. Never throws: the alerts themselves come from the database. */
export async function getAlertWorkerStatus(): Promise<AlertWorkerStatus> {
  if (!env.ALERT_WORKER_HEALTH_URL) return "not_configured";
  try {
    const res = await fetch(env.ALERT_WORKER_HEALTH_URL, { cache: "no-store", redirect: "manual", signal: AbortSignal.timeout(3_000) });
    // A stuck worker answers 503, with the same body.
    return alertWorkerHealthSchema.parse(await res.json());
  } catch (error) {
    console.warn("[alert-worker health]", error);
    return "unreachable";
  }
}
