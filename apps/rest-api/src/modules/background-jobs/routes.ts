import type { ServiceAuth } from "@repo/service-token";
import type { BackgroundJob } from "@repo/schemas/background-jobs";
import { Hono } from "hono";
import { internalAuth } from "@/middleware/internal-auth";

/** GET /internal/jobs: which background jobs run here. Service token (scope `jobs`), called by web-admin's server only. */
export function createBackgroundJobRoutes(deps: { auth: ServiceAuth; legacySecret?: string; list: () => BackgroundJob[] }) {
  const routes = new Hono();
  routes.use("*", internalAuth({ scope: "jobs", auth: deps.auth, legacySecret: deps.legacySecret }));
  routes.get("/", (c) => c.json({ jobs: deps.list() }));
  return routes;
}
