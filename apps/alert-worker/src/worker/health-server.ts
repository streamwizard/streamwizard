import type { AlertWorkerHealth } from "@repo/schemas/alert-worker-health";
import { commit } from "@repo/sentry/commit";
import { isLoopAlive } from "@/worker/liveness";

/** Start the container health endpoint, tracking when the loop last finished a pass. */
export function startHealthServer(port: number, tickSeconds: number): {
  port: number;
  markPassFinished(worked: boolean): void;
  stop(): void;
} {
  const startedAt = Date.now();
  let last: { at: number; worked: boolean } | null = null;
  const server = Bun.serve({
    port,
    fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === "/health") {
        const health: AlertWorkerHealth = {
          ok: isLoopAlive(last?.at ?? startedAt, Date.now(), tickSeconds),
          lastPassAt: last && new Date(last.at).toISOString(),
          lastPassOk: last && last.worked,
        };
        return Response.json({ ...health, commit }, { status: health.ok ? 200 : 503 });
      }
      return new Response("Not Found", { status: 404 });
    },
  });

  return {
    port: server.port!,
    markPassFinished(worked) {
      last = { at: Date.now(), worked };
    },
    stop() {
      server.stop(true);
    },
  };
}
