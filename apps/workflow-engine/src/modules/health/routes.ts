import { Hono } from "hono";

/**
 * Liveness only: answers while the process runs and its workers are running.
 * Never checks Redis or Supabase, so an outage elsewhere can't make Docker
 * restart the engine in a loop (BullMQ reconnects on its own).
 */
export function healthRoutes(isRunning: () => boolean) {
  return new Hono().get("/health", (c) =>
    isRunning() ? c.json({ ok: true }) : c.json({ ok: false, error: "workers stopped" }, 503),
  );
}
