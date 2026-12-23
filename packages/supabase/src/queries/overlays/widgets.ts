import type { PostgrestError, SupabaseClient } from "@supabase/supabase-js";
import { isGuid } from "@repo/schemas/ids";
import type { Database, Json } from "../../types/supabase";

/** Everything that touches the custom-widget tables: widgets, their per-item
 *  instances, and the shared library entries. */

type DBClient = SupabaseClient<Database>;
type OverlayWidgetInsert = Database["public"]["Tables"]["overlay_widgets"]["Insert"];
type OverlayWidgetUpdate = Database["public"]["Tables"]["overlay_widgets"]["Update"];
type OverlayWidgetInstanceInsert = Database["public"]["Tables"]["overlay_widget_instances"]["Insert"];

export type OverlayWidgetRow = Database["public"]["Tables"]["overlay_widgets"]["Row"];

/** The copyable part of a widget — what "install" or "fork" duplicates. */
export interface OverlayWidgetSource {
  name: string;
  description: string;
  html: string;
  js: string;
  extra_css: string;
  fields: unknown;
  tags: string[];
}

export function overlayWidgetColumns(source: OverlayWidgetSource, userId: string): OverlayWidgetInsert {
  return {
    user_id: userId,
    name: source.name,
    description: source.description,
    html: source.html,
    js: source.js,
    extra_css: source.extra_css,
    fields: source.fields as Json,
    tags: source.tags,
  };
}

/** What the overlay needs to render a placed custom widget. */
export const OVERLAY_WIDGET_RUNTIME_COLUMNS = "html, js, extra_css, fields" as const;

/** The editor's per-item instance row; leaves out the runtime `widget_state`. */
export const WIDGET_INSTANCE_EDITOR_COLUMNS =
  "id, overlay_item_id, widget_id, user_id, field_values, created_at, updated_at" as const;

/** A library card: the entry plus the source snapshot its live preview renders. */
export const LIBRARY_ENTRY_CARD_COLUMNS = "id, title, description, tags, installs, source" as const;

/** A pending submission in web-admin: the card, when it was submitted, and the
 *  hash of that content, which the approval hands back. */
export const LIBRARY_ENTRY_REVIEW_COLUMNS = "id, title, description, tags, created_at, source, review_hash" as const;

/** Installing from the library copies the source snapshot taken at submission
 *  (an OverlayWidgetSource), never the author's live widget. */
export const LIBRARY_ENTRY_INSTALL_COLUMNS = "id, source" as const;

export async function selectOverlayWidgets(client: DBClient, userId: string) {
  return client
    .from("overlay_widgets")
    .select("*")
    .eq("user_id", userId)
    .order("updated_at", { ascending: false });
}

export async function selectOverlayWidget(client: DBClient, id: string, userId: string) {
  return client.from("overlay_widgets").select("*").eq("id", id).eq("user_id", userId).single();
}

/** Overlay playback: one widget's source, pinned to the scene owner. */
export async function selectOverlayWidgetRuntime(client: DBClient, id: string, userId: string) {
  return client.from("overlay_widgets").select(OVERLAY_WIDGET_RUNTIME_COLUMNS).eq("id", id).eq("user_id", userId).single();
}

/** Everything a widget's author wrote that can name an event. */
export async function selectOverlayWidgetCode(client: DBClient, userId: string, ids: string[]) {
  return client.from("overlay_widgets").select("html, js, fields").eq("user_id", userId).in("id", ids);
}

export async function selectOverlayWidgetsByIds(client: DBClient, userId: string, ids: string[]) {
  return client.from("overlay_widgets").select("*").eq("user_id", userId).in("id", ids);
}

export async function insertOverlayWidget(client: DBClient, payload: OverlayWidgetInsert) {
  return client.from("overlay_widgets").insert(payload).select().single();
}

/**
 * `data` is the saved row's `updated_at`, or null when nothing was written: the
 * widget is gone, or it isn't at `version` any more (the `updated_at` the
 * changes are based on). Without a `version` the save goes over whatever is there.
 */
export async function updateOverlayWidget(
  client: DBClient,
  id: string,
  userId: string,
  updates: OverlayWidgetUpdate,
  version?: string,
) {
  const query = client.from("overlay_widgets").update(updates).eq("id", id).eq("user_id", userId);
  return (version === undefined ? query : query.eq("updated_at", version)).select("updated_at").maybeSingle();
}

export async function deleteOverlayWidget(client: DBClient, id: string, userId: string) {
  return client.from("overlay_widgets").delete().eq("id", id).eq("user_id", userId);
}

export async function selectWidgetInstanceByItem(client: DBClient, overlayItemId: string, userId: string) {
  return client
    .from("overlay_widget_instances")
    .select(WIDGET_INSTANCE_EDITOR_COLUMNS)
    .eq("overlay_item_id", overlayItemId)
    .eq("user_id", userId)
    .single();
}

/** Field values saved on an instance row, for items placed before values moved into the item config. */
export async function selectWidgetInstanceFieldValues(client: DBClient, instanceId: string, userId: string) {
  return client
    .from("overlay_widget_instances")
    .select("field_values")
    .eq("id", instanceId)
    .eq("user_id", userId)
    .single();
}

/**
 * Runtime state for the widget placed on one overlay item. The overlay API has
 * already proven the item belongs to the caller's scene through the subscriber
 * token; `ownerId` (that scene's user) also pins the row to the item's owner.
 */
export async function selectWidgetInstanceStateByItem(client: DBClient, overlayItemId: string, ownerId: string) {
  return client
    .from("overlay_widget_instances")
    .select("id, widget_state")
    .eq("overlay_item_id", overlayItemId)
    .eq("user_id", ownerId)
    .maybeSingle();
}

/** The custom widget placed on an item of a scene, when it is one of the owner's own. */
export async function selectPlacedWidget(
  client: DBClient,
  overlayItemId: string,
  { sceneId, userId }: { sceneId: string; userId: string },
): Promise<{ data: { id: string } | null; error: PostgrestError | null }> {
  const { data: item, error } = await client
    .from("overlay_items")
    .select("widget_id:config->>widget_id")
    .eq("id", overlayItemId)
    .eq("scene_id", sceneId)
    .eq("type", "custom_widget")
    .maybeSingle();
  // Until a widget is picked for the item, its id is empty.
  if (error || !isGuid(item?.widget_id)) return { data: null, error };
  return client.from("overlay_widgets").select("id").eq("id", item.widget_id).eq("user_id", userId).maybeSingle();
}

/** Saves the runtime state of a placed widget that has no row yet. When another request was first, this state counts. */
export async function insertWidgetInstanceState(
  client: DBClient,
  instance: { overlay_item_id: string; widget_id: string; user_id: string; widget_state: Json },
) {
  return client
    .from("overlay_widget_instances")
    .upsert({ ...instance, updated_at: new Date().toISOString() }, { onConflict: "overlay_item_id" });
}

export async function updateWidgetInstanceState(client: DBClient, instanceId: string, state: Json) {
  return client
    .from("overlay_widget_instances")
    .update({ widget_state: state, updated_at: new Date().toISOString() })
    .eq("id", instanceId);
}

/** Per-item widget state (field values, runtime state) for one placed widget. */
export async function insertOverlayWidgetInstance(client: DBClient, payload: OverlayWidgetInstanceInsert) {
  return client.from("overlay_widget_instances").insert(payload).select().single();
}

/**
 * The whole approved library; callers filter client-side. Deliberately takes no
 * search argument — a server-side filter belongs in bound `.ilike()` calls or
 * `.textSearch()`, never in a string-built `.or()`, which lets the value rewrite
 * the filter (including the `is_approved` scoping).
 */
export async function selectApprovedLibraryEntries(client: DBClient) {
  return client
    .from("overlay_widget_library_entries")
    .select(LIBRARY_ENTRY_CARD_COLUMNS)
    .eq("is_approved", true)
    .order("installs", { ascending: false });
}

export async function selectApprovedLibraryEntry(client: DBClient, entryId: string) {
  return client
    .from("overlay_widget_library_entries")
    .select(LIBRARY_ENTRY_INSTALL_COLUMNS)
    .eq("id", entryId)
    .eq("is_approved", true)
    .single();
}

/** The author's entry for a widget: there is one per widget, and with older ones around the newest counts. */
export async function selectOwnLibraryEntry(client: DBClient, widgetId: string, userId: string) {
  return client
    .from("overlay_widget_library_entries")
    .select("id")
    .eq("widget_id", widgetId)
    .eq("user_id", userId)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
}

/**
 * Submits a listed widget again, as its author. The database sends the entry
 * back to review with a new copy of the widget when anything changed.
 */
export async function resubmitLibraryEntry(
  client: DBClient,
  entryId: string,
  listing: { title: string; description: string; tags: string[] },
) {
  return client.from("overlay_widget_library_entries").update(listing).eq("id", entryId);
}

export async function insertLibraryEntry(
  client: DBClient,
  entry: { widget_id: string; user_id: string; title: string; description: string; tags: string[] },
) {
  // No is_approved: authenticated has no INSERT on it (moderation is
  // service-role only) and the column defaults to false.
  return client.from("overlay_widget_library_entries").insert(entry);
}

// ── Library moderation (service role, web-admin) ─────────────────────────────

/** Entries on one page of the review: each comes with its full source, up to 4 MB. */
export const LIBRARY_REVIEW_PAGE_SIZE = 6;

/** One page of the submissions waiting for review, oldest first. Pages start at 1. */
export async function selectPendingLibraryEntries(client: DBClient, page: number) {
  const from = (page - 1) * LIBRARY_REVIEW_PAGE_SIZE;
  return client
    .from("overlay_widget_library_entries")
    .select(LIBRARY_ENTRY_REVIEW_COLUMNS)
    .eq("is_approved", false)
    .order("created_at", { ascending: true })
    .order("id", { ascending: true })
    .range(from, from + LIBRARY_REVIEW_PAGE_SIZE - 1);
}

export async function countPendingLibraryEntries(client: DBClient) {
  return client
    .from("overlay_widget_library_entries")
    .select("id", { count: "exact", head: true })
    .eq("is_approved", false);
}

/**
 * Approves a pending entry as the reviewer saw it. `reviewHash` is the entry's
 * `review_hash` from the page they decided on; `data` is false when the entry
 * has changed since, is already approved or is gone, and nothing is written.
 */
export async function approveLibraryEntry(client: DBClient, entryId: string, reviewHash: string) {
  return client.rpc("approve_widget_library_entry", { p_entry_id: entryId, p_review_hash: reviewHash });
}

export async function deleteLibraryEntry(client: DBClient, entryId: string) {
  return client.from("overlay_widget_library_entries").delete().eq("id", entryId);
}

export async function incrementWidgetInstalls(client: DBClient, entryId: string) {
  return client.rpc("increment_widget_installs", { entry_id: entryId });
}
