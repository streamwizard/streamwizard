import { AttemptLimiter } from "@/lib/attempt-limiter";
import { supabaseAuth } from "@/middleware/auth";
import { reportError } from "@repo/sentry";
import type { ButtonTrigger } from "@repo/supabase/queries/workflows/triggers";
import { buttonPressed, DEFAULT_BUTTON_LOOK } from "@repo/workflows/catalog/button";
import { buttonPressedEvent } from "@repo/workflows/events/button";
import type { NeutralEvent } from "@repo/workflows/events/types";
import { type Context, Hono } from "hono";
import { z } from "zod";

/**
 * The buttons in the drawer of the StreamWizard Live app: the signed-in
 * user's switched-on workflows that start with "I press a button", and
 * pressing one. The user id comes from the token only.
 */

type ButtonDeps = {
  buttons(userId: string): Promise<ButtonTrigger[]>;
  twitchUserId(userId: string): Promise<string | null>;
  /** Hands the press to the workflow engine. False when it can't be reached: then nothing starts. */
  handIn(userId: string, event: NeutralEvent): Promise<boolean>;
};

const READS_PER_MINUTE = 60;
const PRESSES_PER_MINUTE = 60;

const pressSchema = z.object({ press_id: z.uuid() });

/** What the app draws. Settings it can't read still give a button: the workflow is on. */
function toButton({ workflowId, workflowName, config }: ButtonTrigger) {
  const settings = buttonPressed.config.safeParse(config).data;
  const look = settings?.look ?? DEFAULT_BUTTON_LOOK;
  return { id: workflowId, name: settings?.name || workflowName, icon: look.icon, color: look.color };
}

export function createWorkflowButtonRoutes(deps: ButtonDeps) {
  const reads = new AttemptLimiter({ windowMs: 60_000 });
  const presses = new AttemptLimiter({ windowMs: 60_000 });
  const routes = new Hono();

  // Never cached, errors and the sign-in check's answers included.
  routes.use("*", async (c, next) => {
    c.header("Cache-Control", "no-store");
    await next();
  });

  /** The signed-in user's id, or the answer for a spent limit. */
  function begin(c: Context, limiter: AttemptLimiter, limit: number): string | Response {
    const user = c.var.user;
    if (!user) return c.json({ error: "Unauthorized" }, 401);
    const userId = user.id;
    const wait = limiter.take([{ key: `user:${userId}`, limit }]);
    if (wait === null) return userId;
    c.header("Retry-After", String(wait));
    return c.json({ error: "rate_limited" }, 429);
  }

  function failed(c: Context, error: unknown, what: string, userId: string) {
    reportError(error, `workflow-buttons: ${what}`, { userId });
    return c.json({ error: "failed" }, 500);
  }

  routes.get("/", supabaseAuth(), async (c) => {
    const userId = begin(c, reads, READS_PER_MINUTE);
    if (userId instanceof Response) return userId;
    try {
      return c.json({ buttons: (await deps.buttons(userId)).map(toButton) });
    } catch (error) {
      return failed(c, error, "read", userId);
    }
  });

  // { press_id }: made by the app for each press, so one that is sent again starts nothing twice.
  routes.post("/:id/press", supabaseAuth(), async (c) => {
    const userId = begin(c, presses, PRESSES_PER_MINUTE);
    if (userId instanceof Response) return userId;
    const body = pressSchema.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: "invalid_body" }, 400);
    try {
      const [buttons, broadcasterId] = await Promise.all([deps.buttons(userId), deps.twitchUserId(userId)]);
      const button = buttons.find((one) => one.workflowId === c.req.param("id"));
      // Switched off, deleted or somebody else's: the app reads its list again.
      if (!button) return c.json({ error: "no_button" }, 404);
      if (!broadcasterId) return c.json({ error: "no_twitch" }, 409);
      const { id: workflowId, name } = toButton(button);
      const event = buttonPressedEvent({ workflowId, broadcasterId, pressId: body.data.press_id, name, at: new Date() });
      if (!(await deps.handIn(userId, event))) return c.json({ error: "unavailable" }, 503);
      return c.json({ ok: true }, 202);
    } catch (error) {
      return failed(c, error, "press", userId);
    }
  });

  return routes;
}
