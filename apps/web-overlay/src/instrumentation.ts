export async function register() {
  if (process.env.NODE_ENV === "development") return;

  if (process.env.NEXT_RUNTIME === "nodejs") {
    await import("../sentry.server.config");
    // Checks the settings now: with a missing one every answer is a 500, the
    // health check too. In the other apps proxy.ts does this.
    await import("@/lib/env");
  }

  if (process.env.NEXT_RUNTIME === "edge") {
    await import("../sentry.edge.config");
  }
}

export async function onRequestError(...args: Parameters<typeof import("@sentry/nextjs").captureRequestError>) {
  if (process.env.NODE_ENV === "development") return;
  const { captureRequestError } = await import("@sentry/nextjs");
  return captureRequestError(...args);
}
