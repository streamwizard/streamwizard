import { Hono } from "hono";
import { commandAuthMiddleware } from "@/middleware/command-auth";
import { rateLimitByUser } from "@/middleware/rate-limit";
import { getInstanceById, getInstanceByIdAdmin } from "@/clients/streamwizard-api/instances";
import { OBS_WS_PORT_INTERNAL } from "@/clients/docker";
import { executeObsCommands, validateObsCommands, ObsCommandError } from "@/services/obs/obs-command";
import { issueTicket } from "@/services/auth/ws-tickets";
import { proxyRoute } from "@/services/proxy/ws-proxy";
import { KeyedRateLimiter } from "@/utils/rate-limit";
import { log } from "@/utils/logger";
import type { AppVariables } from "@/types";

const obs = new Hono<{ Variables: AppVariables }>();

const wsTicketLimiter = new KeyedRateLimiter(30, 60_000);
/** Test helper. */
export const resetWsTicketLimiter = () => wsTicketLimiter.reset();

// Scoped obs-websocket for the app (SWIRL-431), opened with an "obsctl" ticket
// from POST /instances/:id/ws-ticket below. OIM logs in to OBS itself and only
// forwards the obs:command allowlist (services/proxy/obs-scoped.ts). A WS
// upgrade can't carry the Authorization header, so this sits before the
// command-auth middleware, like /instances/:id/obsws in routes/instances.ts.
obs.get(
  "/instances/:id/ws",
  proxyRoute(OBS_WS_PORT_INTERNAL, 10, "obsctl", (id, ticket) => getInstanceById(id, ticket.userId), undefined, true),
);

obs.use("*", commandAuthMiddleware);

// Ticket for the scoped socket above. Only rest-api's obs:command node token
// for one user and one instance (c.var.nodeToken); command-key callers get 403.
// 200 { ticket, expires_in: 30 }, 401 bad token, 403 wrong scope/instance/owner
// or command key, 404 unknown instance, 409 instance not running, 429 rate limited.
obs.post(
  "/instances/:id/ws-ticket",
  async (c, next) => {
    const token = c.get("nodeToken");
    if (!token) return c.json({ error: "Forbidden" }, 403);
    if (token.instanceId !== c.req.param("id")) {
      log("warn", "obs ws-ticket refused: token is for another instance", { instanceId: c.req.param("id"), actor: token.userId });
      return c.json({ error: "Forbidden" }, 403);
    }
    await next();
  },
  rateLimitByUser(wsTicketLimiter, "Too many ticket requests, try again later"),
  async (c) => {
    const instanceId = c.req.param("id");
    const token = c.get("nodeToken")!;
    const instance = await getInstanceByIdAdmin(instanceId);
    if (!instance) return c.json({ error: "Instance not found" }, 404);
    if (instance.user_id !== token.userId) {
      log("warn", "obs ws-ticket refused: instance not the caller's", { instanceId, actor: token.userId });
      return c.json({ error: "Forbidden" }, 403);
    }
    if (instance.status !== "running") return c.json({ error: `Instance is not running (status: ${instance.status})` }, 409);
    return c.json({ ticket: issueTicket({ userId: token.userId, scope: "obsctl", instanceId }), expires_in: 30 });
  },
);

// Public, per-node-key-authenticated OBS control for the obs-auto-switcher.
// Reachable over the node's Cloudflare tunnel, gated by this node's obs_command
// key. Node tokens are refused here (403): the app goes through the scoped
// socket above, and a token must not fall through to the key's wider allowlist.
// This endpoint speaks obs-websocket on the node, so the OBS password never
// leaves the node.
//
// Body: { commands: [{ request: "SetCurrentProgramScene", params: { sceneUuid } }, ...] }
// 200:  { results: [{ ok, response | error, code? }, ...] }  (per-command outcome;
//       code = obs-websocket request status when OBS refused, e.g. 600 not found;
//       error "timeout" = no answer came, OBS may still have done it; "skipped" = never sent)
// 400 invalid/whitelisted-out request, 401 bad credential, 403 node token,
// 404 unknown instance, 409 instance not running, 502 obs-websocket unreachable,
// 504 earlier commands took all the time and nothing was sent.
obs.post("/instances/:id/command", async (c) => {
  const instanceId = c.req.param("id");
  if (c.get("nodeToken")) {
    return c.json({ error: "Forbidden" }, 403);
  }

  let body: { commands?: unknown };
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: "Invalid JSON body" }, 400);
  }

  try {
    const commands = validateObsCommands(body.commands);
    const instance = await getInstanceByIdAdmin(instanceId);
    if (!instance) {
      return c.json({ error: "Instance not found" }, 404);
    }
    const results = await executeObsCommands(instance, commands);
    return c.json({ results });
  } catch (err) {
    if (err instanceof ObsCommandError) {
      return c.json({ error: err.message }, err.status);
    }
    log("error", "obs command failed", { instanceId, actor: "command-key", error: (err as Error).message });
    return c.json({ error: "Internal error" }, 500);
  }
});

export default obs;
