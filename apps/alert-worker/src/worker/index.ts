import { Sentry } from "@/sentry";
import { flushSentry, reportError, reportFatal } from "@repo/sentry";
import { env } from "@/lib/env";
import { runEvaluationPass } from "@repo/alerting/engine";
import { homeEnv } from "@repo/alerting/home-env";
import { closeMetrics } from "@repo/metrics";
import { startWorkLoop, type WorkLoop } from "@repo/work-loop";
import { pingHealthchecks, reportCheckIn } from "@/worker/monitoring";
import { startHealthServer } from "@/worker/health-server";

process.on("uncaughtException", (err) => {
  reportFatal(err, "alert-worker");
});
process.on("unhandledRejection", (reason) => {
  console.error("[alert-worker] unhandledRejection", reason);
  Sentry.captureException(reason);
});

let stopped = false;
let loop: WorkLoop | undefined;

function requestStop(signal: string): void {
  if (stopped) {
    console.error(`[alert-worker] second ${signal} — exiting without finishing the pass`);
    process.exit(1);
  }
  stopped = true;
  console.log(`[alert-worker] ${signal} received — stopping after the current pass`);
  void loop?.stop();
}
process.on("SIGTERM", () => requestStop("SIGTERM"));
process.on("SIGINT", () => requestStop("SIGINT"));

async function tick(): Promise<boolean> {
  try {
    const summary = await runEvaluationPass();
    console.log(`[alert-worker] ${new Date().toISOString()} ok ${JSON.stringify(summary)}`);
    await pingHealthchecks();
    reportCheckIn(true);
    return true;
  } catch (err) {
    // The engine handles dependency failures internally. This catches a pass
    // that died as a whole, such as from a bug.
    console.error(`[alert-worker] ${new Date().toISOString()} FAILED`, err);
    Sentry.captureException(err);
    await pingHealthchecks("/fail");
    reportCheckIn(false);
    return false;
  }
}

export async function startWorker(): Promise<void> {
  const once = process.argv.includes("--once");
  console.log(`[alert-worker] starting env=${homeEnv()} tick=${env.TICK_SECONDS}s${once ? " (single pass)" : ""}`);

  if (once) {
    const ok = await tick();
    await closeMetrics();
    await Sentry.flush(2_000).catch(() => {});
    process.exit(ok ? 0 : 1);
  }

  const healthServer = startHealthServer(env.PORT, env.TICK_SECONDS);
  if (!stopped) {
    loop = startWorkLoop({
      intervalMs: env.TICK_SECONDS * 1000,
      pass: async () => {
        healthServer.markPassFinished(await tick());
      },
      onError: (error) => reportError(error, "alert-worker: loop"),
    });
    await loop.done;
  }
  healthServer.stop();
  // The results of the last checks are still waiting to be sent.
  await closeMetrics();
  console.log("[alert-worker] stopped");
  // A failed final pass would otherwise never reach Sentry.
  await flushSentry();
}
