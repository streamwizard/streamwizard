import type { Client } from "discord.js";
import { createServiceAuth } from "@repo/service-token";
import { allServiceKeys } from "@repo/service-token/public-keys";
import { env } from "@/lib/env";
import { createInternalApp } from "./app";

/** Starts the server and returns a stop function: nothing new comes in after it,
 * and it resolves when what was asked is answered. Always serves /health; the
 * dashboard API only when SERVICE_PUBLIC_KEYS (or, for now, the old
 * DISCORD_BOT_SERVICE_JWKS or
 * DISCORD_BOT_INTERNAL_SECRET) is set. */
export function startInternalServer(client: Client): () => Promise<void> {
  const jwks = allServiceKeys(env.DISCORD_BOT_SERVICE_JWKS, env.SERVICE_PUBLIC_KEYS);
  if (!jwks && !env.DISCORD_BOT_INTERNAL_SECRET) {
    console.log("[internal-http] SERVICE_PUBLIC_KEYS not set, serving /health only");
  }
  const app = createInternalApp(client, {
    auth: createServiceAuth({ audience: "discord-bot", jwks }),
    legacySecret: env.DISCORD_BOT_INTERNAL_SECRET,
  });
  const server = Bun.serve({ port: env.DISCORD_BOT_INTERNAL_PORT, fetch: app.fetch });
  console.log(`[internal-http] Listening on :${server.port}`);
  return () => server.stop();
}
