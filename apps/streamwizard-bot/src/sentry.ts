import * as Sentry from "@sentry/bun";
import { getSentryOptions, createSupabaseIntegration, createConsoleLogsIntegration } from "@repo/sentry";

// All apps of an environment read one Doppler config, so the DSN has the app's
// name in it. The bare SENTRY_DSN is for the dev configs, which are per app.
const dsn = process.env.SENTRY_DSN_STREAMWIZARD_BOT || process.env.SENTRY_DSN;

if (dsn && process.env.NODE_ENV !== "development") {
  Sentry.init({
    ...getSentryOptions({ dsn, service: "streamwizard-bot" }),
    integrations: [createSupabaseIntegration(Sentry), createConsoleLogsIntegration()],
  });
  console.log("[sentry] active");
} else {
  console.log("[sentry] inactive (no SENTRY_DSN)");
}

export { Sentry };
