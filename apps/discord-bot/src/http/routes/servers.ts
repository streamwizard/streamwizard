import { Hono } from "hono";
import type { Client } from "discord.js";
import type { ServiceAuth } from "@repo/service-token";
import { FEATURES } from "@/modules/features";
import { SERVER_BASE_ROUTES } from "@/modules/servers/routes";
import { streamerServerOnly } from "../middleware/guild";
import { serviceTokenAuth } from "../middleware/service-auth";
import type { StreamerEnv } from "../types";
import { readJson } from "../validation";

/** Mounted on SERVERS_PATH. The token has to name the server in the path. */
export function serverRoutes(client: Client, auth: ServiceAuth): Hono<StreamerEnv> {
  const app = new Hono<StreamerEnv>();
  app.use("*", serviceTokenAuth({ scope: "discord-servers", auth, target: (c) => c.req.param("guildId") }));
  app.use("*", streamerServerOnly(client));

  for (const route of [...SERVER_BASE_ROUTES, ...FEATURES.flatMap(({ serverRoutes: routes = [] }) => routes)]) {
    app.post(route.path, async (c) => {
      const { status, body } = await route.answer({
        client: c.get("client"),
        guildId: c.req.param("guildId") ?? "",
        id: c.req.param("id"),
        json: await readJson(c),
      });
      return c.json(body, status);
    });
  }
  return app;
}
