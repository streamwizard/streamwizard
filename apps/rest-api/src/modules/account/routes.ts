import { Hono } from "hono";
import { reportError } from "@repo/sentry";
import { supabase } from "@repo/supabase";
import { getTwitchIntegrationWithTokenByUserId } from "@repo/supabase/queries/users/user";
import { supabaseAuth } from "@/middleware/auth";
import { deleteOwnAccount } from "@/modules/account/delete";

// /api/account: the signed-in user's own account, for the StreamWizard Live
// phone app (Bearer access token). Mounted after the "/api/*" CORS and
// Supabase middleware in app.ts.

const UNAUTHORIZED = { error: "Unauthorized", message: "Please sign in to access this resource" };

export const accountRoutes = new Hono();

// web_setup: the user finished setup on the web, i.e. StreamWizard holds a
// Twitch token for them. Only that fact leaves; the token never does.
accountRoutes.get("/", supabaseAuth(), async (c) => {
  c.header("Cache-Control", "no-store");
  const user = c.var.user;
  if (!user) return c.json(UNAUTHORIZED, 401);
  const { data, error } = await getTwitchIntegrationWithTokenByUserId(supabase, user.id);
  // PGRST116: .single() found no row, so no Twitch link yet.
  if (error && error.code !== "PGRST116") {
    reportError(error, "account: web setup", { userId: user.id });
    return c.json({ error: "Could not read the account" }, 500);
  }
  return c.json({ web_setup: data?.access_token_ciphertext != null });
});

// The signed-in user deletes their own account, like the web's settings page.
accountRoutes.delete("/", supabaseAuth(), async (c) => {
  c.header("Cache-Control", "no-store");
  const user = c.var.user;
  if (!user) return c.json(UNAUTHORIZED, 401);
  const result = await deleteOwnAccount(user, c.req.raw);
  if (!result.ok) return c.json({ error: result.error }, 500);
  return c.body(null, 204);
});
