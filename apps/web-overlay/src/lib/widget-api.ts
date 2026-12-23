import "server-only";

import type { NextRequest } from "next/server";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { getTwitchUserIdByUserId } from "@repo/supabase/queries/users/user";
import {
  getOverlayItemWidgetAuth,
  getOverlaySceneBySubscriberToken,
  getOverlaySceneWidgetAuth,
} from "@repo/supabase/queries/overlays/overlays";
import { isWidgetSessionTokenOf, parseWidgetSessionToken } from "@repo/schemas/widgets/session-token";
import { createWindowLimit } from "@repo/ttl-cache/window-limit";
import { env } from "@/lib/env";
import { readBearerToken } from "@repo/service-token/bearer";
import { overlayTokenSchema } from "@/schemas/overlay-token";

/**
 * Shared plumbing for the API routes overlay widgets call from inside their
 * iframe: CORS, bearer-token extraction, and turning a token into the channel
 * it belongs to.
 *
 * Two tokens reach these routes. A custom widget's script holds a widget
 * token (`@repo/schemas/widgets/session-token`): derived from the scene token
 * for the one item the widget is, good for these routes only. The overlay page
 * itself, and its built-in widgets, hold the scene's subscriber token.
 */

/**
 * Widget iframes are `sandbox="allow-scripts"` with no `allow-same-origin`, so
 * the document has an opaque origin and its requests carry `Origin: null`.
 * That is the isolation working as intended — author JS must never reach the
 * overlay origin's cookies or storage — so the API answers the opaque origin
 * rather than the sandbox being widened to satisfy CORS.
 *
 * Safe because these routes carry no ambient authority: no cookies, and no
 * `Access-Control-Allow-Credentials`, so a browser will not attach one. Each is
 * authorised by the token in the Authorization header, which also scopes the
 * answer to a single channel. Anyone able to send `Origin: null` still needs
 * that token, and once they have it the browser was never what was stopping
 * them.
 */
const OPAQUE_ORIGIN = "null";

const ALLOWED_ORIGINS = new Set(
  [
    env.NEXT_PUBLIC_OVERLAY_URL, // prod overlay URL
    env.NEXT_PUBLIC_BASE_URL, // streamwizard dashboard (editor preview)
    OPAQUE_ORIGIN, // sandboxed widget iframe on either of the above
  ].filter(Boolean)
);

export function corsHeaders(req: NextRequest): Record<string, string> {
  const origin = req.headers.get("origin") ?? OPAQUE_ORIGIN;
  const headers: Record<string, string> = {
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
    Vary: "Origin",
  };
  // Omitted rather than empty for a disallowed origin. An empty value is still
  // a header the browser has to reject, and it reads in devtools as a broken
  // deployment rather than as a refusal.
  if (ALLOWED_ORIGINS.has(origin)) headers["Access-Control-Allow-Origin"] = origin;
  return headers;
}

/**
 * The subscriber token is a secret; prefer the Authorization header so it stays
 * out of URLs and logs. Query token remains supported for widgets written
 * against the original contract.
 */
export function bearerToken(req: NextRequest): string | null {
  return readBearerToken(req.headers.get("authorization"));
}

/**
 * subscriber_token is always 32 random bytes as lowercase hex (the column
 * default and resetSceneUrl). Routes answer 403 for anything else
 * before it reaches the rate limiter or the database, so a made-up string of
 * any size never gets stored.
 */
export function isPlausibleToken(token: unknown): token is string {
  return overlayTokenSchema.safeParse(token).success;
}

/**
 * A token in one of the two formats the widget API takes: a widget token or a
 * scene's subscriber token. Routes answer 403 for anything else before it
 * reaches the rate limiter or the database.
 */
export function isWidgetApiToken(token: unknown): token is string {
  return isPlausibleToken(token) || parseWidgetSessionToken(token) !== null;
}

/** Who a widget API token speaks for. */
export interface WidgetApiCaller {
  sceneId: string;
  /** The scene owner: the only tenant a route may read or write. */
  userId: string;
  /**
   * A widget token names the one placed item whose state it reaches; null is a
   * widget that isn't placed yet, with no item state at all. Left out for the
   * scene's own token, which reaches every item of its scene.
   */
  onlyItemId?: string | null;
}

/** A custom widget is the only item that runs with a token of its own. */
const WIDGET_ITEM_TYPE = "custom_widget";

/**
 * token → the scene it belongs to and what it reaches there. Null means no
 * such token: a format we don't know, a scene or item that is gone, or a widget
 * token that doesn't match the scene's current token (the overlay URL was
 * reset). Throws when a lookup fails, so a widget is told to try again rather
 * than that it isn't allowed.
 */
export async function resolveWidgetApiToken(token: string): Promise<WidgetApiCaller | null> {
  const widget = parseWidgetSessionToken(token);
  if (!widget) {
    if (!isPlausibleToken(token)) return null;
    const { data: scene, error } = await getOverlaySceneBySubscriberToken(supabaseAdmin, token);
    if (error) throw error;
    return scene ? { sceneId: scene.id, userId: scene.user_id } : null;
  }

  if (widget.itemId === null) {
    const { data: scene, error } = await getOverlaySceneWidgetAuth(supabaseAdmin, widget.sceneId);
    if (error) throw error;
    if (!scene || !(await isWidgetSessionTokenOf(widget, scene.subscriber_token))) return null;
    return { sceneId: scene.id, userId: scene.user_id, onlyItemId: null };
  }

  // One lookup: the item, in the scene the token names, with that scene.
  const { data: item, error } = await getOverlayItemWidgetAuth(supabaseAdmin, widget.itemId, widget.sceneId);
  if (error) throw error;
  if (!item || item.type !== WIDGET_ITEM_TYPE) return null;
  if (!(await isWidgetSessionTokenOf(widget, item.scene.subscriber_token))) return null;
  return { sceneId: item.scene.id, userId: item.scene.user_id, onlyItemId: item.id };
}

/**
 * token → the scene owner's user id.
 *
 * This and broadcasterIdForToken are the only places an owner or broadcaster
 * id may come from. Accepting one from the request would turn every overlay
 * into an open Helix proxy for any channel on Twitch, so the parameter simply
 * does not exist in the API. Null means no such token; both throw when a
 * lookup fails.
 */
export async function userIdForToken(token: string): Promise<string | null> {
  return (await resolveWidgetApiToken(token))?.userId ?? null;
}

/** token → the scene's Twitch channel id. */
export async function broadcasterIdForToken(token: string): Promise<string | null> {
  const userId = await userIdForToken(token);
  if (!userId) return null;
  return getTwitchUserIdByUserId(supabaseAdmin, userId);
}

/**
 * Per-token bucket. Deliberately generous compared with the ws-server's
 * per-IP limit: a widget legitimately makes a burst at load (badges,
 * cheermotes, emotes) and then re-anchors its counters every minute.
 *
 * Per-instance, since it lives in memory — acceptable because the asset cache
 * and the live single-flight already collapse upstream calls regardless of how
 * many viewers get through.
 *
 * Bounded: it used to be a plain Map keyed by whatever token string arrived,
 * unauthenticated, so junk tokens grew it without limit. Now only tokens in
 * a real format are counted (callers check isWidgetApiToken first), and the
 * cache evicts its oldest entries past maxEntries.
 */
const RATE_LIMIT = 60;
const RATE_WINDOW_MS = 60_000;

const tokenLimited = createWindowLimit({ limit: RATE_LIMIT, windowMs: RATE_WINDOW_MS, maxEntries: 5000 });

export function isRateLimited(token: string): boolean {
  if (!isWidgetApiToken(token)) return true;
  return tokenLimited(token);
}

/**
 * `users` is the one resource that takes ids from the caller, and its misses
 * go to Helix on the shared app token. A per-token limit alone doesn't bound
 * that: every scene has its own token and a token can be reset, so one account
 * could hold any number of buckets. This one is keyed on the channel the token
 * resolves to, so all of an owner's scenes share it.
 */
const USERS_PER_OWNER_LIMIT = 60;
const ownerLimited = createWindowLimit({ limit: USERS_PER_OWNER_LIMIT, windowMs: RATE_WINDOW_MS, maxEntries: 5000 });

export function isUsersLookupLimited(broadcasterId: string): boolean {
  return ownerLimited(broadcasterId);
}

/**
 * Helix `/users` batches this instance may send per minute for widget lookups,
 * across every owner. The app token's bucket also serves EventSub, badges,
 * stream state and the rest, so widget lookups get a slice of it, never all
 * of it. Past the cap a request still answers, with cached users only.
 */
const USERS_HELIX_BUDGET = 120;
const helixBudgetSpent = createWindowLimit({ limit: USERS_HELIX_BUDGET, windowMs: RATE_WINDOW_MS, maxEntries: 1 });

export function takeUsersHelixBudget(): boolean {
  return !helixBudgetSpent("users");
}
