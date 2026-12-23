import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { reportError } from "@repo/sentry";
import { overlayItemBelongsToScene } from "@repo/supabase/queries/overlays/overlays";
import {
  insertWidgetInstanceState,
  selectPlacedWidget,
  selectWidgetInstanceStateByItem,
  updateWidgetInstanceState,
} from "@repo/supabase/queries/overlays/widgets";
// Was a second copy of the same allowlist. Shared now so the sandboxed-iframe
// origin can't be handled in one route and forgotten in the other.
import {
  corsHeaders,
  isRateLimited,
  isWidgetApiToken,
  resolveWidgetApiToken,
  type WidgetApiCaller,
} from "@/lib/widget-api";
import {
  MAX_WIDGET_STATE_BODY_BYTES,
  MAX_WIDGET_STATE_BYTES,
  widgetItemIdSchema,
  widgetStateBytes,
  widgetStateWriteSchema,
  type WidgetState,
} from "@/schemas/widget-state";
import { readBearerToken } from "@repo/service-token/bearer";

export function OPTIONS(req: NextRequest) {
  return new NextResponse(null, { status: 204, headers: corsHeaders(req) });
}

function unauthorized(req: NextRequest) {
  return NextResponse.json({ error: "Not found or unauthorized" }, { status: 403, headers: corsHeaders(req) });
}

/**
 * The token checks every request passes before any lookup: the token's
 * format, then the per-token budget shared with the other widget API routes.
 */
function refuseToken(req: NextRequest, token: string): NextResponse | null {
  if (!isWidgetApiToken(token)) return unauthorized(req);
  if (isRateLimited(token)) {
    return NextResponse.json({ error: "Too many requests" }, { status: 429, headers: corsHeaders(req) });
  }
  return null;
}

/**
 * Who asks, or null when the token doesn't reach the item; throws on a failed
 * lookup. A widget's own token reaches the one item it was made for. The
 * overlay page's scene token reaches every item of its scene.
 */
async function resolveCaller(token: string, itemId: string): Promise<WidgetApiCaller | null> {
  const caller = await resolveWidgetApiToken(token);
  if (!caller) return null;

  if (caller.onlyItemId !== undefined) {
    // Resolving the token already found this item in its scene.
    if (caller.onlyItemId !== itemId) return null;
  } else if (!(await overlayItemBelongsToScene(supabaseAdmin, itemId, caller.sceneId))) {
    return null;
  }
  return caller;
}

/** The row that holds the item's state. A widget has none until it saves for the first time. */
async function findInstance(caller: WidgetApiCaller, itemId: string) {
  const { data, error } = await selectWidgetInstanceStateByItem(supabaseAdmin, itemId, caller.userId);
  if (error) throw error;
  return data;
}

/** False when the item holds no widget that could have a state. Throws when the save fails. */
async function saveState(caller: WidgetApiCaller, itemId: string, state: WidgetState) {
  const instance = await findInstance(caller, itemId);
  if (instance) {
    const { error } = await updateWidgetInstanceState(supabaseAdmin, instance.id, state);
    if (error) throw error;
    return true;
  }

  const { data: widget, error: lookupError } = await selectPlacedWidget(supabaseAdmin, itemId, caller);
  if (lookupError) throw lookupError;
  if (!widget) return false;
  const { error } = await insertWidgetInstanceState(supabaseAdmin, {
    overlay_item_id: itemId,
    widget_id: widget.id,
    user_id: caller.userId,
    widget_state: state,
  });
  if (error) throw error;
  return true;
}

// The token is a secret: header only, so it stays out of URLs, logs and
// request bodies.
function bearerToken(req: NextRequest): string | null {
  return readBearerToken(req.headers.get("authorization"));
}

export async function GET(req: NextRequest) {
  const token = bearerToken(req);
  const itemId = req.nextUrl.searchParams.get("itemId");

  if (!token || !itemId) {
    return NextResponse.json({ error: "Missing token or itemId" }, { status: 400, headers: corsHeaders(req) });
  }

  const parsedItemId = widgetItemIdSchema.safeParse(itemId);
  if (!parsedItemId.success) {
    return NextResponse.json({ error: "Invalid itemId" }, { status: 400, headers: corsHeaders(req) });
  }

  const refused = refuseToken(req, token);
  if (refused) return refused;

  let state: unknown;
  try {
    const caller = await resolveCaller(token, parsedItemId.data);
    if (!caller) return unauthorized(req);
    state = (await findInstance(caller, parsedItemId.data))?.widget_state ?? {};
  } catch (error) {
    reportError(error, "widget-state.read", { itemId: parsedItemId.data });
    return NextResponse.json({ error: "Failed to read state" }, { status: 500, headers: corsHeaders(req) });
  }

  return NextResponse.json({ state }, { headers: corsHeaders(req) });
}

export async function POST(req: NextRequest) {
  // The token comes first: the body is only read for a token in the right
  // format that is inside its budget.
  const token = bearerToken(req);
  if (!token) {
    return NextResponse.json({ error: "Missing or invalid fields" }, { status: 400, headers: corsHeaders(req) });
  }
  const refused = refuseToken(req, token);
  if (refused) return refused;

  const raw = await req.text();
  if (Buffer.byteLength(raw, "utf8") > MAX_WIDGET_STATE_BODY_BYTES) {
    return NextResponse.json({ error: "Body too large" }, { status: 413, headers: corsHeaders(req) });
  }
  let body: unknown;
  try {
    // `null` is valid JSON with no fields to read; treat it as an empty body.
    body = JSON.parse(raw) ?? {};
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400, headers: corsHeaders(req) });
  }

  const { itemId, state } = body as Record<string, unknown>;

  const parsed = widgetStateWriteSchema.safeParse({ itemId, state });
  if (!parsed.success) {
    return NextResponse.json({ error: "Missing or invalid fields" }, { status: 400, headers: corsHeaders(req) });
  }
  if (widgetStateBytes(parsed.data.state) > MAX_WIDGET_STATE_BYTES) {
    return NextResponse.json(
      { error: `State exceeds ${MAX_WIDGET_STATE_BYTES} bytes` },
      { status: 413, headers: corsHeaders(req) }
    );
  }

  try {
    const caller = await resolveCaller(token, parsed.data.itemId);
    if (!caller || !(await saveState(caller, parsed.data.itemId, parsed.data.state))) return unauthorized(req);
  } catch (error) {
    reportError(error, "widget-state.write", { itemId: parsed.data.itemId });
    return NextResponse.json({ error: "Failed to save state" }, { status: 500, headers: corsHeaders(req) });
  }

  return NextResponse.json({ ok: true }, { headers: corsHeaders(req) });
}
