import * as Sentry from "@sentry/nextjs";
import { getSentryOptions, createSupabaseIntegration, createConsoleLogsIntegration } from "@repo/sentry";

Sentry.init({
  ...getSentryOptions({ dsn: process.env.SENTRY_DSN_WEB_STREAMWIZARD || process.env.SENTRY_DSN!, service: "web-streamwizard" }),
  // Analytics calls on their way to PostHog. Every page makes several, and each
  // would count as a trace.
  ignoreSpans: [{ attributes: { "http.target": /^\/ingest\// } }],
  integrations: [createSupabaseIntegration(Sentry), createConsoleLogsIntegration()],
});
