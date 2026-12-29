import { Hono } from "hono";
import { sentry } from "@sentry/hono/bun";
import { createConsoleLogsIntegration, createSupabaseIntegration, getSentryOptions } from "@repo/sentry";
import { commit } from "@repo/sentry/commit";
import { metricsMiddleware } from "@repo/metrics";
import type { BackgroundJob } from "@repo/schemas/background-jobs";
import { createServiceAuth } from "@repo/service-token";
import { cors } from "hono/cors";
import { Sentry } from "@/sentry";
import { env } from "@/env";
import { internalCallerKeys } from "@/lib/service-keys";
import { supabase } from "@repo/supabase";
import { getTwitchUserIdByUserId, hasTwitchLogin } from "@repo/supabase/queries/users/user";
import { createApiErrorHandler } from "@/middleware/error-handler";
import { securityMiddleware } from "@/middleware/security";
import { supabaseMiddleware } from "@/middleware/auth";
import { obsNodeAuthCacheStats } from "@/middleware/obs-node-auth";
import { ingestNodeAuthCacheStats } from "@/middleware/ingest-node-auth";
import { deleteAccount } from "@/modules/accounts/delete-account";
import { createAccountRoutes } from "@/modules/accounts/routes";
import { createAutoSwitcherRoutes } from "@/modules/auto-switcher/routes";
import { createBackgroundJobRoutes } from "@/modules/background-jobs/routes";
import { userAutoSwitcherRoutes } from "@/modules/auto-switcher/user-routes";
import { createCmsDraftRoutes } from "@/modules/cms-drafts/routes";
import { draftStore, findAgentKey, noteAgentKeyUsed } from "@/modules/cms-drafts/store";
import { eventsubRoutes } from "@/modules/eventsub/routes";
import { ingestNodeRoutes } from "@/modules/ingest-nodes/routes";
import { diagnosticsIntake } from "@/modules/live-diagnostics/intake";
import { createLiveDiagnosticsRoutes } from "@/modules/live-diagnostics/routes";
import { liveSessionRoutes } from "@/modules/live-sessions/routes";
import { obsNodeRoutes } from "@/modules/obs-nodes/routes";
import { obsPluginRoutes } from "@/modules/obs-plugin/routes";
import { clipSyncRoutes } from "@/modules/streams/routes";
import { photoWait, saveStreamPhoto } from "@/modules/stream-photos/live";
import { createStreamPhotoRoutes } from "@/modules/stream-photos/routes";
import { createWorkflowButtonRoutes } from "@/modules/workflows/buttons";
import { workflowIntake } from "@/modules/workflows/intake";
import { listButtonTriggers } from "@repo/supabase/queries/workflows/triggers";
import { internalBackups, proxmoxWebhook } from "@/routes/backups";
import { createEmailPreferenceRoutes } from "@/modules/email-preferences/routes";
import { recordEmailUnsubscribe } from "@/modules/email-preferences/unsubscribe";

/**
 * Builds the Hono app: the middleware chain and every module's routes, in the
 * order they must run. Starts nothing; index.ts serves what this returns and
 * says which background jobs run.
 */
export function createApp(backgroundJobs: () => BackgroundJob[]): Hono {
  const app = new Hono();

  // Liveness probe for the monitoring alert-worker — registered before every
  // middleware so probe traffic never hits Sentry tracing or http_request
  // metrics.
  //
  // The auth cache stats ride along: those caches are what keeps the node
  // agents' poll loop off Supabase, so a hit rate that quietly collapses is the
  // first sign the egress bill is about to come back.
  app.get("/health", (c) =>
    c.json({
      ok: true,
      commit,
      caches: { nodeAuth: obsNodeAuthCacheStats(), ingestNodeAuth: ingestNodeAuthCacheStats() },
    }),
  );

  // ============================================
  // SECURITY MIDDLEWARE (Applied in order)
  // ============================================

  // Sentry must be first — sets up tracing and Hono's onError capture.
  // All apps of an environment read one Doppler config, so the DSN has the app's
  // name in it. The bare SENTRY_DSN is for the dev configs, which are per app.
  const sentryDsn = env.SENTRY_DSN_REST_API || env.SENTRY_DSN;

  if (sentryDsn && env.NODE_ENV !== "development") {
    app.use("*", sentry(app, {
      ...getSentryOptions({ dsn: sentryDsn, service: "rest-api" }),
      integrations: [createSupabaseIntegration(Sentry), createConsoleLogsIntegration()],
    }));
    console.log("[sentry] active");
  } else {
    console.log("[sentry] inactive (no SENTRY_DSN)");
  }

  app.use("*", metricsMiddleware("rest-api"));
  app.use("*", securityMiddleware.requestId());

  // 2. HTTPS enforcement (production only)
  app.use("*", securityMiddleware.enforceHttps());

  // 3. Security headers
  app.use("*", securityMiddleware.securityHeaders());

  // 6. Brute force protection (after auth, before routes)
  app.use("*", securityMiddleware.bruteForceProtection());

  // 7. Body size, before any route reads one. After the brute force check,
  // which needs the address of the untouched request.
  app.use("*", securityMiddleware.limitBody());

  // Anything a route or middleware throws: generic JSON 500 with the request id.
  app.onError(createApiErrorHandler());

  // ============================================
  // ROUTES
  // ============================================

  app.get("/", (c) => {
    return c.json({ message: "StreamWizard API", version: "1.0.0" });
  });

  // Twitch EventSub Webhook Handler
  app.route("/webhooks/twitch/eventsub", eventsubRoutes);

  // Proxmox VE / PBS notification webhooks (backup monitoring). Token header
  // auth inside the route; 404 unless configured (prod only).
  app.route("/webhooks/proxmox", proxmoxWebhook);

  // PostHog Workflows unsubscribe links, mirrored into marketing_consents.
  // Token header auth inside the route; 404 unless the secret is set.
  app.route(
    "/webhooks/posthog",
    createEmailPreferenceRoutes({
      secret: env.POSTHOG_WEBHOOK_SECRET,
      recordUnsubscribe: (input) => recordEmailUnsubscribe(supabase, input),
    }),
  );

  // Backup status for web-admin's server side (bearer secret). Before the
  // "/api/*" CORS + Supabase middleware: no browser and no user session here.
  app.route("/internal/backups", internalBackups);

  // Which background jobs run here, for web-admin. Same reason.
  app.route(
    "/internal/jobs",
    createBackgroundJobRoutes({
      auth: createServiceAuth({ audience: "rest-api", jwks: internalCallerKeys() }),
      legacySecret: env.REST_API_INTERNAL_SECRET,
      list: backgroundJobs,
    }),
  );

  // The auto scene switcher (service token of obs-auto-switcher). Same
  // reason: server to server, before the "/api/*" middleware.
  app.route("/internal/auto-switcher", createAutoSwitcherRoutes(internalCallerKeys()));

  // Node claim handshake -- called by obs-instance-manager's install script
  // from a fresh, untrusted VM with a one-time token, no Supabase session
  // involved. Registered before the cookie/CORS-oriented "/api/*" middleware
  // below so it doesn't inherit either, same as the webhook route above.
  app.route("/api/obs-nodes", obsNodeRoutes);

  // Same rationale as above, for ingest-server's install script.
  app.route("/api/ingest-nodes", ingestNodeRoutes);

  // The StreamWizard plugin in OBS, with its plugin token: no browser and no
  // Supabase session either.
  app.route("/api/obs-plugin", obsPluginRoutes);

  // Drafts of an admin's AI agent, with a key of its own. Before the "/api/*"
  // middleware as well: no browser calls it, and a user session means nothing here.
  app.route("/api/cms-drafts", createCmsDraftRoutes({ store: draftStore, find: findAgentKey, onUsed: noteAgentKeyUsed }));

  // ============================================
  // API ROUTES (User-facing)
  // ============================================

  // Enable CORS for API routes
  app.use(
    "/api/*",
    cors({
      origin: ["http://localhost:3000", "https://streamwizard.org", "https://staging.streamwizard.org"], // Add your frontend URLs
      credentials: true,
      allowMethods: ["GET", "POST", "PUT", "DELETE", "OPTIONS"],
      allowHeaders: ["Content-Type", "Authorization"],
    }),
  );

  // Apply Supabase middleware to all API routes
  app.use("/api/*", supabaseMiddleware());

  // Clip sync for the signed-in user, behind the CORS and Supabase middleware above.
  app.route("/api/clips", clipSyncRoutes);

  // The signed-in user's own auto switcher (place, frozen time, hold) for the phone app (SWIRL-491).
  app.route("/api/auto-switcher", userAutoSwitcherRoutes);

  // The signed-in user's account in the phone app: whether it is set up, and
  // "Delete account" with the same steps as on the website.
  app.route("/api/account", createAccountRoutes({ deleteAccount, isSetUp: (userId) => hasTwitchLogin(supabase, userId) }));

  // The workflow buttons in the phone app's drawer: the list, and a press.
  app.route(
    "/api/workflow-buttons",
    createWorkflowButtonRoutes({
      buttons: (userId) => listButtonTriggers(supabase, userId),
      twitchUserId: (userId) => getTwitchUserIdByUserId(supabase, userId),
      handIn: (userId, event) => workflowIntake?.handIn(userId, event) ?? Promise.resolve(false),
    }),
  );

  // The phone app sends a photo of the stream for a workflow, or why there is none.
  app.route(
    "/api/stream-photos",
    createStreamPhotoRoutes({ wait: photoWait, save: saveStreamPhoto, handIn: (userId, event) => workflowIntake?.handIn(userId, event) ?? Promise.resolve(false) }),
  );

  // The StreamWizard Live phone app: its sessions, and the account's Cloud OBS.
  app.route("/api/live", liveSessionRoutes);

  // The diagnostics someone sends us from the StreamWizard Live app.
  app.route("/api/live/diagnostics", createLiveDiagnosticsRoutes(diagnosticsIntake));

  return app;
}
