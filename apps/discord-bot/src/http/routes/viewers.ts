import { Hono, type Context } from "hono";
import type { Client } from "discord.js";
import { VIEWER_ROUTES } from "@repo/discord-bot-client/contract";
import { reportError } from "@repo/sentry";
import type { ServiceAuth } from "@repo/service-token";
import { FEATURES } from "@/modules/features";
import { connectedOnly } from "../middleware/guild";
import { serviceTokenAuth } from "../middleware/service-auth";
import { readJson } from "../validation";

const { linked } = VIEWER_ROUTES;

/** Who a request is about. Undefined, so refused, for a body that names nobody. */
async function viewerOf(c: Context): Promise<string | undefined> {
  return linked.body.safeParse(await readJson(c)).data?.discordUserId;
}

/** Mounted on VIEWERS_PATH. The token has to name the viewer in the body. */
export function viewerRoutes(client: Client, auth: ServiceAuth): Hono {
  const app = new Hono();
  app.use("*", serviceTokenAuth({ scope: "discord-viewers", auth, target: viewerOf }));
  app.use("*", connectedOnly(client));

  app.post(linked.path, async (c) => {
    const { discordUserId } = linked.body.parse(await readJson(c));
    // After the answer: the viewer is looking at a page that waits for it.
    for (const { name, viewerLinked } of FEATURES) {
      void viewerLinked?.(discordUserId).catch((error) => reportError(error, "discord-bot viewers: linked", { feature: name }));
    }
    return c.json({ ok: true });
  });
  return app;
}
