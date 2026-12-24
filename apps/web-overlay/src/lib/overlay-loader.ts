import "server-only";

import {
  getActiveOverlaySceneBySlugMaybe,
  getActiveOverlaySceneBySubscriberToken,
  getOverlayItemsForPlayback,
  OverlayTooLargeError,
} from "@repo/supabase/queries/overlays/overlays";
import { listOverlayLiveStates } from "@repo/supabase/queries/overlays/live-states";
import type { OverlayItemLiveState } from "@repo/schemas/overlay-live";
import type { Json } from "@repo/supabase";
import type { OverlayItemRow, OverlaySceneRow } from "@/types/overlays";
import { safeDecodeOverlaySegment } from "@/lib/overlay-route-params";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { isRetiredSlug } from "@repo/supabase/overlay-slug";
import { reportError } from "@repo/sentry";
import { nextClientAddress } from "@repo/client-address";
import { MissLimiter } from "@repo/ttl-cache/miss-limiter";
import { headers } from "next/headers";
import {
  DISPLAY_FIELD_KEYS,
  type DisplayFieldKey,
} from "@repo/ui/overlay";
import { z } from "zod";

type LoadOverlayErrorCode =
  | "MISSING_LOOKUP"
  | "SCENE_NOT_FOUND"
  | "OVERLAY_TOO_LARGE"
  | "DATABASE_ERROR";

type LoadOverlayResult =
  | { ok: true; scene: OverlaySceneRow; items: OverlayItemRow[]; liveStates: OverlayItemLiveState[] }
  | { ok: false; code: LoadOverlayErrorCode; message: string };

// Overlay pages load once and then stay open, so a real visitor misses a slug
// a handful of times at most (a typo, a deleted overlay).
const slugMisses = new MissLimiter({ limit: 30, windowMs: 60_000 });

/** The `[overlayId]` route segment: an overlay slug. */
const overlayIdSchema = z.string().max(512);

const SLUG_NOT_FOUND: LoadOverlayResult = {
  ok: false,
  code: "SCENE_NOT_FOUND",
  message: "No active overlay scene found for that URL.",
};

// Shown in OBS when the database read fails; the detail goes to Sentry.
const OVERLAY_LOAD_FAILED = "Couldn't load this overlay. It retries on the next refresh.";
const OVERLAY_TOO_LARGE = "This overlay is too big to load. Remove some elements from it in the editor.";

function asRecord(j: Json): Record<string, unknown> {
  return typeof j === "object" && j !== null && !Array.isArray(j)
    ? (j as Record<string, unknown>)
    : {};
}

function mergeDisplayChildrenIntoClipsWidgets(
  items: OverlayItemRow[],
): OverlayItemRow[] {
  const clipsParents = new Map<string, OverlayItemRow>();
  for (const it of items) {
    if (it.type === "clips_widget") {
      clipsParents.set(it.id, it);
    }
  }

  const childrenByParent = new Map<
    string,
    Array<{ item: OverlayItemRow; cfg: Record<string, unknown> }>
  >();

  for (const item of items) {
    if (item.type !== "clip_display_field" || item.is_visible === false)
      continue;
    const cfg = asRecord(item.config);
    const parentId =
      typeof cfg.parentClipItemId === "string" ? cfg.parentClipItemId : null;
    if (!parentId || !clipsParents.has(parentId)) continue;
    const list = childrenByParent.get(parentId) ?? [];
    list.push({ item, cfg });
    childrenByParent.set(parentId, list);
  }

  const passthroughTypes = new Set([
    "clip_display_field", // merged away
  ]);

  const result: OverlayItemRow[] = [];

  for (const item of items) {
    if (passthroughTypes.has(item.type)) continue;

    if (item.type !== "clips_widget") {
      result.push(item);
      continue;
    }

    const base = asRecord(item.config);
    const children = childrenByParent.get(item.id) ?? [];

    children.sort((a, b) => {
      const ao = typeof a.cfg.stackOrder === "number" ? a.cfg.stackOrder : 0;
      const bo = typeof b.cfg.stackOrder === "number" ? b.cfg.stackOrder : 0;
      return ao - bo;
    });

    const displayFields: Partial<Record<DisplayFieldKey, boolean>> = {};
    const displayFieldLayouts: Partial<
      Record<
        DisplayFieldKey,
        { x: number; y: number; w: number; h: number; fontSize: number }
      >
    > = {};
    const displayFieldLocks: Partial<Record<DisplayFieldKey, boolean>> = {};

    const existingFields = asRecord(base.displayFields as Json);
    const existingLayouts = asRecord(base.displayFieldLayouts as Json);
    const existingLocks = asRecord(base.displayFieldLocks as Json);

    for (const key of DISPLAY_FIELD_KEYS) {
      const v = existingFields[key];
      displayFields[key] = typeof v === "boolean" ? v : false;
    }

    for (const key of DISPLAY_FIELD_KEYS) {
      const ly = existingLayouts[key];
      if (ly && typeof ly === "object" && !Array.isArray(ly)) {
        const o = ly as Record<string, unknown>;
        displayFieldLayouts[key] = {
          x: typeof o.x === "number" ? o.x : 0,
          y: typeof o.y === "number" ? o.y : 0,
          w: typeof o.w === "number" ? o.w : 100,
          h: typeof o.h === "number" ? o.h : 100,
          fontSize: typeof o.fontSize === "number" ? o.fontSize : 14,
        };
      }
    }

    for (const key of DISPLAY_FIELD_KEYS) {
      const lk = existingLocks[key];
      displayFieldLocks[key] = lk === true;
    }

    const orderFromChildren: DisplayFieldKey[] = [];

    for (const { cfg } of children) {
      const fk = cfg.fieldKey;
      if (typeof fk !== "string") continue;
      if (!(DISPLAY_FIELD_KEYS as readonly string[]).includes(fk))
        continue;
      const key = fk as DisplayFieldKey;
      displayFields[key] = true;

      const layoutRaw = cfg.layout;
      if (
        layoutRaw &&
        typeof layoutRaw === "object" &&
        !Array.isArray(layoutRaw)
      ) {
        const ly = layoutRaw as Record<string, unknown>;
        displayFieldLayouts[key] = {
          x: typeof ly.x === "number" ? ly.x : 0,
          y: typeof ly.y === "number" ? ly.y : 0,
          w: typeof ly.w === "number" ? ly.w : 100,
          h: typeof ly.h === "number" ? ly.h : 100,
          fontSize: typeof ly.fontSize === "number" ? ly.fontSize : 14,
        };
      }

      displayFieldLocks[key] = cfg.isLayoutLocked === true;
      orderFromChildren.push(key);
    }

    let displayFieldOrder: DisplayFieldKey[];

    const parentOrderRaw = base.displayFieldOrder;
    if (orderFromChildren.length > 0) {
      const rest = DISPLAY_FIELD_KEYS.filter(
        (k) => !orderFromChildren.includes(k),
      );
      displayFieldOrder = [...orderFromChildren, ...rest];
    } else if (Array.isArray(parentOrderRaw)) {
      displayFieldOrder = [];
      for (const entry of parentOrderRaw) {
        if (
          typeof entry === "string" &&
          (DISPLAY_FIELD_KEYS as readonly string[]).includes(entry)
        ) {
          displayFieldOrder.push(entry as DisplayFieldKey);
        }
      }
      for (const k of DISPLAY_FIELD_KEYS) {
        if (!displayFieldOrder.includes(k)) displayFieldOrder.push(k);
      }
    } else {
      displayFieldOrder = [...DISPLAY_FIELD_KEYS];
    }

    const mergedConfig = {
      ...base,
      displayFields,
      displayFieldLayouts,
      displayFieldLocks,
      displayFieldOrder,
    } as Json;

    result.push({
      ...item,
      config: mergedConfig,
    });
  }

  return result;
}

/** Trusted server fetch (service role) of the scene `lookup` finds and its visible items. */
async function loadOverlay(lookup: ReturnType<typeof getActiveOverlaySceneBySlugMaybe>): Promise<LoadOverlayResult> {
  const { data: scene, error: sceneError } = await lookup;

  if (sceneError) {
    // The result object is only rendered as a broken overlay in OBS — without
    // this, a DB failure leaves no trace anywhere.
    reportError(sceneError, "overlay.loadOverlay: scene query");
    return {
      ok: false,
      code: "DATABASE_ERROR",
      message: OVERLAY_LOAD_FAILED,
    };
  }

  if (!scene) return SLUG_NOT_FOUND;

  const [{ data: rawItems, error: itemsError }, liveStates] = await Promise.all([
    getOverlayItemsForPlayback(supabaseAdmin, scene.id),
    // Without them the overlay shows the design, which beats no overlay.
    listOverlayLiveStates(supabaseAdmin, scene.id).catch((error: unknown) => {
      reportError(error, "overlay.loadOverlay: live states query");
      return [];
    }),
  ]);

  if (itemsError instanceof OverlayTooLargeError) {
    // The streamer's to fix, and an open overlay asks again and again, so no report.
    console.log("[overlay-loader]", itemsError.message);
    return { ok: false, code: "OVERLAY_TOO_LARGE", message: OVERLAY_TOO_LARGE };
  }
  if (itemsError) {
    reportError(itemsError, "overlay.loadOverlay: items query");
    return {
      ok: false,
      code: "DATABASE_ERROR",
      message: OVERLAY_LOAD_FAILED,
    };
  }

  // A workflow can show an element the design hides, and the other way around.
  // What stays hidden isn't sent: this page is public.
  const liveVisible = new Map(liveStates.map((state) => [state.itemId, state.visible]));
  const visibleFirst = rawItems.filter((row) => liveVisible.get(row.id) ?? row.is_visible !== false);
  const items = mergeDisplayChildrenIntoClipsWidgets(visibleFirst);

  return { ok: true, scene, items, liveStates };
}

/** The overlay a subscriber token belongs to, for the open page's own reload. */
export function loadOverlayBySubscriberToken(token: string): Promise<LoadOverlayResult> {
  return loadOverlay(getActiveOverlaySceneBySubscriberToken(supabaseAdmin, token));
}

/**
 * Loads the overlay for the path segment of `/[overlayId]`. Overlays load by
 * slug only: the segment must be the current slug of an active scene.
 *
 * A public read by design: the overlay page has no session, and the slug is
 * the credential. Only the page calls it, so it is a plain server-only
 * function rather than a server action anyone could POST to.
 */
export async function loadOverlaySceneByOverlayId(
  overlayId: string,
): Promise<LoadOverlayResult> {
  const parsed = overlayIdSchema.safeParse(overlayId);
  if (!parsed.success) return SLUG_NOT_FOUND;
  const slug = safeDecodeOverlaySegment(parsed.data.trim()).trim();
  if (!slug) {
    return {
      ok: false,
      code: "MISSING_LOOKUP",
      message: "Missing overlay slug in the URL.",
    };
  }

  // The slug is the overlay's only secret, so a caller that keeps missing is
  // guessing. Past the limit every slug answers "not found" without a query.
  const ip = nextClientAddress(await headers());
  if (slugMisses.isBlocked(ip)) return SLUG_NOT_FOUND;

  // Short pre-suffix slugs are guessable; past the cutoff they answer "not
  // found" whether or not a scene still has one, and count as a miss.
  if (isRetiredSlug(slug)) {
    slugMisses.recordMiss(ip);
    return SLUG_NOT_FOUND;
  }

  const result = await loadOverlay(getActiveOverlaySceneBySlugMaybe(supabaseAdmin, slug));
  if (!result.ok && result.code === "SCENE_NOT_FOUND") slugMisses.recordMiss(ip);
  return result;
}
