import { reportError } from "@repo/sentry";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { secretsMatch } from "@/lib/secret-compare";
import { emailUnsubscribeSchema } from "@/modules/email-preferences/schemas";
import type { UnsubscribeResult } from "@/modules/email-preferences/unsubscribe";

// POST /webhooks/posthog/email-unsubscribe: called by a PostHog webhook
// destination when someone uses the unsubscribe link in one of our emails.
// Shared-secret header auth; 404 while the secret is unset.

export const POSTHOG_WEBHOOK_TOKEN_HEADER = "x-posthog-webhook-token";

export interface EmailPreferenceDeps {
  secret: string | undefined;
  recordUnsubscribe: (input: { userId: string; category: string }) => Promise<UnsubscribeResult>;
}

export function createEmailPreferenceRoutes(deps: EmailPreferenceDeps) {
  const routes = new Hono();

  routes.post(
    "/email-unsubscribe",
    bodyLimit({ maxSize: 16 * 1024, onError: (c) => c.json({ error: "Payload too large" }, 413) }),
    async (c) => {
      if (!deps.secret) return c.json({ error: "Not found" }, 404);
      if (!secretsMatch(c.req.header(POSTHOG_WEBHOOK_TOKEN_HEADER), deps.secret)) {
        return c.json({ error: "Unauthorized" }, 401);
      }

      const parsed = emailUnsubscribeSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) return c.json({ error: "Invalid body" }, 400);

      try {
        const result = await deps.recordUnsubscribe({ userId: parsed.data.distinct_id, category: parsed.data.category });
        return c.json({ result }, result === "recorded" ? 200 : 202);
      } catch (error) {
        reportError(error, "email-preferences.unsubscribe", { category: parsed.data.category });
        return c.json({ error: "Could not record the unsubscribe" }, 500);
      }
    },
  );

  return routes;
}
