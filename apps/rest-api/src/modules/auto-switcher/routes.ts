import { Hono } from "hono";
import type { ServiceJwk } from "@repo/service-token";
import { parseUuid } from "@/lib/node-schemas";
import { serviceTokenAuth } from "@/middleware/service-token-auth";
import { clearExpiredHold, getSwitcherConfig, listSwitcherConfigs } from "@/modules/auto-switcher/configs";
import { runObsCommands, type ObsCommandOutcome } from "@/modules/auto-switcher/obs-command";
import { obsCommandBodySchema, transitionSchema } from "@/modules/auto-switcher/schemas";
import { recordTransition } from "@/modules/auto-switcher/transitions";

// /internal/auto-switcher: the new scene switcher's only way to Supabase,
// Twitch chat, the event log and OBS (design §17.2). Every route takes a
// service token of obs-auto-switcher (scope auto-switcher, audience
// rest-api); without WS_SERVICE_JWKS the routes answer 404.

const COMMAND_FAILURE_STATUS = {
  not_enabled: 404,
  obs_not_running: 409,
  obs_unreachable: 502,
  node_busy: 503,
  node_error: 502,
  node_timeout: 504,
} as const satisfies Record<Extract<ObsCommandOutcome, { ok: false }>["error"], number>;

const INVALID_USER = { error: "invalid_user_id" };

export function createAutoSwitcherRoutes(jwks: { keys: ServiceJwk[] } | undefined): Hono {
  const routes = new Hono();
  routes.use("*", serviceTokenAuth("auto-switcher", jwks));

  routes.get("/configs", async (c) => c.json({ configs: await listSwitcherConfigs() }));

  routes.get("/configs/:userId", async (c) => {
    const userId = parseUuid(c.req.param("userId"));
    if (!userId) return c.json(INVALID_USER, 400);
    const config = await getSwitcherConfig(userId);
    return config ? c.json(config) : c.json({ error: "not_found" }, 404);
  });

  // Upper bound: the Supabase lookup of the user's instance (well under 1 s,
  // none when cached) plus one 7 s deadline shared by every send to the node.
  // The switcher's own client timeout must be above that (10 s), or it may
  // retry a batch the node is still running.
  routes.post("/users/:userId/obs-command", async (c) => {
    const userId = parseUuid(c.req.param("userId"));
    if (!userId) return c.json(INVALID_USER, 400);
    const body = obsCommandBodySchema.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: "invalid_commands" }, 400);
    const outcome = await runObsCommands(userId, body.data.commands);
    if (outcome.ok) return c.json({ results: outcome.results });
    return c.json({ error: outcome.error }, COMMAND_FAILURE_STATUS[outcome.error]);
  });

  routes.post("/users/:userId/transitions", async (c) => {
    const userId = parseUuid(c.req.param("userId"));
    if (!userId) return c.json(INVALID_USER, 400);
    const body = transitionSchema.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: "invalid_transition" }, 400);
    return c.json(await recordTransition(userId, body.data));
  });

  routes.post("/users/:userId/hold/clear", async (c) => {
    const userId = parseUuid(c.req.param("userId"));
    if (!userId) return c.json(INVALID_USER, 400);
    return c.json({ cleared: await clearExpiredHold(userId, new Date()) });
  });

  return routes;
}
