import { Hono, type Context } from "hono";
import { z } from "zod";
import { reportError } from "@repo/sentry";
import { supabase } from "@repo/supabase";
import { AUTO_SWITCHER_PLACE_PRESETS } from "@repo/schemas/auto-switcher/constants";
import { autoSwitcherPresetToRow } from "@repo/schemas/auto-switcher/form";
import {
  updateAutoSwitcherPreset,
  updateSceneOverride,
  type AutoSwitcherConfigRow,
} from "@repo/supabase/queries/irl/auto-switcher";
import { usersWithActiveSubscription } from "@repo/supabase/queries/subscriptions/subscriptions";
import { AttemptLimiter } from "@/lib/attempt-limiter";
import { postInternalBroadcast } from "@/lib/ws-server";
import { supabaseAuth } from "@/middleware/auth";
import { readConfigRow } from "@/modules/auto-switcher/configs";
import {
  applyPresetChange,
  FROZEN_MAX_S,
  FROZEN_MIN_S,
  userSwitcherView,
  type PresetChange,
} from "@/modules/auto-switcher/user-view";

// /api/auto-switcher: the signed-in user's own auto switcher, for the
// StreamWizard Live phone app (SWIRL-491, Bearer access token). Only the
// user's own row: the id comes from the token, never from the request. Writes
// touch the place, the custom values or the hold only; scenes and everything
// else stay a website job. Mounted after the "/api/*" CORS and Supabase
// middleware in app.ts. Errors are { error: code } for the phone to branch on.

const UNAUTHORIZED = { error: "Unauthorized", message: "Please sign in to access this resource" };

/** The app reads when the live view or the Switcher tab shows: 30 a minute per user, like the Cloud OBS state. */
const READS_PER_USER = 30;
/** Taps and stepper saves (debounced on the phone) and scene holds: 30 a minute per user. */
const WRITES_PER_USER = 30;
const reads = new AttemptLimiter({ windowMs: 60 * 1000 });
const writes = new AttemptLimiter({ windowMs: 60 * 1000 });

/** Tests only. */
export function resetUserSwitcherLimits(): void {
  reads.clear();
  writes.clear();
}

const placeBodySchema = z.strictObject({ place: z.enum([...AUTO_SWITCHER_PLACE_PRESETS, "own"]) });
const frozenBodySchema = z.strictObject({ frozen_s: z.number().int().min(FROZEN_MIN_S).max(FROZEN_MAX_S) });
const holdBodySchema = z.strictObject({
  scene_uuid: z.string().min(1).max(200),
  scene_name: z.string().max(200).nullable(),
  // Like the website's hold: none = until released.
  duration_minutes: z.number().int().min(1).max(24 * 60).nullable().optional(),
});

/**
 * The saved row to the switcher through ws-server, as the website does, so it
 * reacts within about a second. The row is the truth: a failed push is logged
 * (postInternalBroadcast) and the switcher's own re-read picks the change up.
 */
async function pushToSwitcher(row: AutoSwitcherConfigRow): Promise<void> {
  try {
    await postInternalBroadcast(row.user_id, "streamwizard.auto_switcher_config", row);
  } catch (error) {
    reportError(error, "auto-switcher.user: push", { userId: row.user_id });
  }
}

type Limited = { userId: string } | Response;

/** The signed-in user's id, or the answer for no user or a spent limit. Before the body is read. */
function begin(c: Context, limiter: AttemptLimiter, limit: number): Limited {
  const user = c.var.user;
  if (!user) return c.json(UNAUTHORIZED, 401);
  const wait = limiter.take([{ key: `user:${user.id}`, limit }]);
  if (wait !== null) {
    c.header("Retry-After", String(wait));
    return c.json({ error: "rate_limited" }, 429);
  }
  return { userId: user.id };
}

/**
 * The user's row for a write: 403 without an active Cloud OBS plan, 404
 * without a row, 409 while the switcher is off. A release (`release`) needs
 * neither the plan nor the switcher on: stopping always works. A failed read
 * throws (a 500 the app can retry), it is never "no plan".
 */
async function rowForWrite(c: Context, userId: string, release = false): Promise<AutoSwitcherConfigRow | Response> {
  const [row, planHolders] = await Promise.all([
    readConfigRow(userId),
    release ? null : usersWithActiveSubscription(supabase, [userId], "cloud_obs"),
  ]);
  if (planHolders && !planHolders.has(userId)) {
    return c.json({ error: "no_plan", message: "This needs an active Cloud OBS plan." }, 403);
  }
  if (!row) return c.json({ error: "no_setup" }, 404);
  if (!row.enabled && !release) return c.json({ error: "switcher_off" }, 409);
  return row;
}

/**
 * The new values come from the row as read, so the write only lands on that
 * row (its updated_at): a save from the website in between is not undone. On
 * a change in between: read again and try once more, then 409 "changed".
 */
async function changePreset(c: Context, userId: string, change: PresetChange): Promise<Response> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const row = await rowForWrite(c, userId);
    if (row instanceof Response) return row;
    const next = applyPresetChange(row, change);
    if (!next) return c.json({ error: "no_own_values" }, 409);
    const { data, error } = await updateAutoSwitcherPreset(supabase, userId, autoSwitcherPresetToRow(next), row.updated_at);
    if (error) {
      reportError(error, "auto-switcher.user: preset", { userId });
      return c.json({ error: "failed" }, 500);
    }
    if (data) {
      await pushToSwitcher(data);
      return c.json(userSwitcherView(data, Date.now()));
    }
  }
  return c.json({ error: "changed", message: "The settings changed meanwhile. Try again." }, 409);
}

async function setHold(c: Context, hold: { scene_uuid: string | null; scene_name: string | null; expires_at: string | null }, userId: string) {
  const { data, error } = await updateSceneOverride(supabase, userId, {
    override_scene_uuid: hold.scene_uuid,
    override_scene_name: hold.scene_name,
    override_expires_at: hold.expires_at,
  });
  if (error) {
    reportError(error, "auto-switcher.user: hold", { userId });
    return c.json({ error: "failed" }, 500);
  }
  if (!data) return c.json({ error: "no_setup" }, 404);
  await pushToSwitcher(data);
  return c.json(userSwitcherView(data, Date.now()));
}

async function jsonBody(c: Context): Promise<unknown> {
  return c.req.json().catch(() => null);
}

export const userAutoSwitcherRoutes = new Hono();

// Never cached, errors and the sign-in check's answers included.
userAutoSwitcherRoutes.use("*", async (c, next) => {
  c.header("Cache-Control", "no-store");
  await next();
});

// What the app draws: setup, place, frozen time, the places, the saved scenes and a hold.
// No row yet is a normal answer (setup "none"), not a 404: a 404 means a server without this route.
userAutoSwitcherRoutes.get("/", supabaseAuth(), async (c) => {
  const start = begin(c, reads, READS_PER_USER);
  if (start instanceof Response) return start;
  try {
    return c.json(userSwitcherView(await readConfigRow(start.userId), Date.now()));
  } catch (error) {
    reportError(error, "auto-switcher.user: read", { userId: start.userId });
    return c.json({ error: "failed" }, 500);
  }
});

// A tap on a place card: { place: "fixed" | "city" | "move" | "remote" | "own" }.
userAutoSwitcherRoutes.put("/place", supabaseAuth(), async (c) => {
  const start = begin(c, writes, WRITES_PER_USER);
  if (start instanceof Response) return start;
  const body = placeBodySchema.safeParse(await jsonBody(c));
  if (!body.success) return c.json({ error: "invalid_body" }, 400);
  return changePreset(c, start.userId, { place: body.data.place });
});

// The frozen-time stepper: { frozen_s: 1..60 }.
userAutoSwitcherRoutes.put("/frozen-time", supabaseAuth(), async (c) => {
  const start = begin(c, writes, WRITES_PER_USER);
  if (start instanceof Response) return start;
  const body = frozenBodySchema.safeParse(await jsonBody(c));
  if (!body.success) return c.json({ error: "invalid_body" }, 400);
  return changePreset(c, start.userId, { frozen_s: body.data.frozen_s });
});

// A scene tap in the app while the switcher is on holds that scene, like the deck.
userAutoSwitcherRoutes.put("/hold", supabaseAuth(), async (c) => {
  const start = begin(c, writes, WRITES_PER_USER);
  if (start instanceof Response) return start;
  const body = holdBodySchema.safeParse(await jsonBody(c));
  if (!body.success) return c.json({ error: "invalid_body" }, 400);
  const row = await rowForWrite(c, start.userId);
  if (row instanceof Response) return row;
  const minutes = body.data.duration_minutes ?? null;
  return setHold(
    c,
    {
      scene_uuid: body.data.scene_uuid,
      scene_name: body.data.scene_name,
      expires_at: minutes ? new Date(Date.now() + minutes * 60_000).toISOString() : null,
    },
    start.userId,
  );
});

// Release: the switcher takes over again. Also while it is off, so a stale hold can go.
userAutoSwitcherRoutes.delete("/hold", supabaseAuth(), async (c) => {
  const start = begin(c, writes, WRITES_PER_USER);
  if (start instanceof Response) return start;
  const row = await rowForWrite(c, start.userId, true);
  if (row instanceof Response) return row;
  return setHold(c, { scene_uuid: null, scene_name: null, expires_at: null }, start.userId);
});
