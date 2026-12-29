import * as Sentry from "@sentry/bun";
import { getSentryOptions } from "@repo/sentry";

// Preloaded with `bun --preload ./src/sentry.ts`, so it runs before the rest.
// Off without SENTRY_DSN. What it sends: every log("error", …) (utils/logger.ts),
// errors in a route and what crashes the process.

/** Starts Sentry. Returns why it is off, or null. Never throws: a node with a typo in its settings must still run its instances. */
export function startSentry(env: Record<string, string | undefined>): string | null {
  if (!env.SENTRY_DSN) return "SENTRY_DSN isn't set";
  try {
    const options = getSentryOptions({ dsn: env.SENTRY_DSN, service: "obs-instance-manager" });
    Sentry.init({
      ...options,
      initialScope: { tags: { ...options.initialScope.tags, node_id: env.NODE_ID ?? "unknown" } },
      // Only errors: this server carries the viewer's video and sockets, so no
      // spans around its requests, and its logs stay on the node.
      integrations: (defaults) => defaults.filter(({ name }) => name !== "BunServer"),
      tracesSampleRate: undefined,
      enableLogs: false,
    });
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

const off = startSentry(process.env);
console.log(off === null ? "[sentry] active" : `[sentry] off: ${off}`);
