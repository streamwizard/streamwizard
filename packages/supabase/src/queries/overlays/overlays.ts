import type { PostgrestError, SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types/supabase";

type DBClient = SupabaseClient<Database>;
type OverlaySceneInsert = Database["public"]["Tables"]["overlay_scenes"]["Insert"];
type OverlayItemRow = Database["public"]["Tables"]["overlay_items"]["Row"];
type OverlaySceneUpdate = Database["public"]["Tables"]["overlay_scenes"]["Update"];

export async function getOverlayScenes(client: DBClient, userId: string) {
  return client.from("overlay_scenes").select("*").eq("user_id", userId).order("updated_at", { ascending: false });
}

/** What adding an overlay to OBS as a browser source needs. */
export const OVERLAY_SCENE_OBS_SOURCE_COLUMNS = "id, name, slug, width, height, is_active";

export async function getOverlayScenesForObsSource(client: DBClient, userId: string) {
  return client
    .from("overlay_scenes")
    .select(OVERLAY_SCENE_OBS_SOURCE_COLUMNS)
    .eq("user_id", userId)
    .order("updated_at", { ascending: false })
    .limit(200);
}

/** What onboarding needs to show an overlay's OBS link. Never the subscriber token. */
export const OVERLAY_SCENE_LINK_COLUMNS = "id, name, slug, width, height, is_active" as const;

/** The user's most recently changed OBS overlay (not a GPS one), for picking up where onboarding left off. */
export async function getLatestObsOverlaySceneLink(client: DBClient, userId: string) {
  return client
    .from("overlay_scenes")
    .select(OVERLAY_SCENE_LINK_COLUMNS)
    .eq("user_id", userId)
    .eq("render_mode", "obs")
    .order("updated_at", { ascending: false })
    .limit(1)
    .maybeSingle();
}

/** The user's OBS overlays (not the GPS ones) by name, most recently changed first, for a picker. */
export async function listObsOverlayNames(client: DBClient, userId: string): Promise<{ id: string; name: string }[]> {
  const { data, error } = await client
    .from("overlay_scenes")
    .select("id, name")
    .eq("user_id", userId)
    .eq("render_mode", "obs")
    .order("updated_at", { ascending: false })
    .limit(200);
  if (error) throw new Error(`Couldn't load overlay names: ${error.message}`);
  return data;
}

/** Just the user's overlay slugs, for spotting old-format URLs. */
export async function getOverlaySceneSlugs(client: DBClient, userId: string) {
  return client.from("overlay_scenes").select("slug").eq("user_id", userId).limit(500);
}

export async function countOverlayScenes(client: DBClient, userId: string) {
  const { count, error } = await client
    .from("overlay_scenes")
    .select("id", { count: "exact", head: true })
    .eq("user_id", userId);
  return { count: count ?? 0, error };
}

export async function getOverlayScene(client: DBClient, id: string, userId: string) {
  const { data: scene, error: sceneError } = await client
    .from("overlay_scenes")
    .select("*")
    .eq("id", id)
    .eq("user_id", userId)
    .single();

  if (sceneError) return { scene: null, items: null, groups: null, error: sceneError };

  const { data: items, error: itemsError } = await client
    .from("overlay_items")
    .select("*")
    .eq("scene_id", id)
    .order("z_index", { ascending: true });

  if (itemsError) return { scene: null, items: null, groups: null, error: itemsError };

  const { data: groups, error: groupsError } = await client
    .from("overlay_item_groups")
    .select("*")
    .eq("scene_id", id);

  if (groupsError) return { scene: null, items: null, groups: null, error: groupsError };
  return { scene, items: items ?? [], groups: groups ?? [], error: null };
}

export async function getOverlaySceneBySlug(client: DBClient, slug: string) {
  const { data: scene, error: sceneError } = await client
    .from("overlay_scenes")
    .select("*")
    .eq("slug", slug)
    .single();

  if (sceneError) return { scene: null, items: null, error: sceneError };

  const { data: items, error: itemsError } = await client
    .from("overlay_items")
    .select("*")
    .eq("scene_id", scene.id)
    .order("z_index", { ascending: true });

  if (itemsError) return { scene: null, items: null, error: itemsError };
  return { scene, items: items ?? [], error: null };
}

/**
 * Creates a scene and returns the stored row. For a scene created with the
 * owner's own client the database keeps the name part of `payload.slug` and
 * draws the 16-character random suffix itself, so read the slug from the
 * returned row, never from the payload.
 */
export async function createOverlayScene(client: DBClient, payload: OverlaySceneInsert) {
  return client.from("overlay_scenes").insert(payload).select().single();
}

export async function updateOverlayScene(client: DBClient, id: string, userId: string, updates: OverlaySceneUpdate) {
  return client.from("overlay_scenes").update(updates).eq("id", id).eq("user_id", userId).select().single();
}

export async function deleteOverlayScene(client: DBClient, id: string, userId: string) {
  return client.from("overlay_scenes").delete().eq("id", id).eq("user_id", userId);
}

export async function getOverlayItems(client: DBClient, sceneId: string) {
  return client.from("overlay_items").select("*").eq("scene_id", sceneId);
}

export async function getActiveOverlaySceneBySlug(client: DBClient, slug: string) {
  return client
    .from("overlay_scenes")
    .select("*")
    .eq("slug", slug)
    .eq("is_active", true)
    .single();
}

export async function getOverlaySceneRow(client: DBClient, id: string, userId: string) {
  return client
    .from("overlay_scenes")
    .select("*")
    .eq("id", id)
    .eq("user_id", userId)
    .single();
}

export async function getAllOverlayItemsByScene(client: DBClient, sceneId: string) {
  return client
    .from("overlay_items")
    .select("*")
    .eq("scene_id", sceneId)
    .order("z_index", { ascending: true });
}

/**
 * The item settings one overlay loads with at most, as JSON. The database
 * refuses a save above the same number (enforce_overlay_config_size), and
 * measures the slightly longer jsonb text, so whatever it takes also loads.
 */
export const MAX_OVERLAY_CONFIG_BYTES = 4 * 1024 * 1024;

/** An overlay whose items together are past MAX_OVERLAY_CONFIG_BYTES. */
export class OverlayTooLargeError extends Error {
  override name = "OverlayTooLargeError";
}

/** Items per request. Most overlays fit in one. */
const PLAYBACK_PAGE_SIZE = 50;

/**
 * The items of a scene for whoever opens its public URL, bottom layer first.
 * Reads page by page and stops past MAX_OVERLAY_CONFIG_BYTES: one process
 * serves every overlay, so each one takes a bounded share of its memory.
 */
export async function getOverlayItemsForPlayback(
  client: DBClient,
  sceneId: string,
): Promise<{ data: OverlayItemRow[]; error: null } | { data: null; error: PostgrestError | OverlayTooLargeError }> {
  const items: OverlayItemRow[] = [];
  let bytes = 0;
  for (let last: string | null = null; ; ) {
    let page = client.from("overlay_items").select("*").eq("scene_id", sceneId);
    if (last) page = page.gt("id", last);
    const { data, error } = await page.order("id", { ascending: true }).limit(PLAYBACK_PAGE_SIZE);
    if (error) return { data: null, error };

    for (const row of data) bytes += Buffer.byteLength(JSON.stringify(row.config));
    if (bytes > MAX_OVERLAY_CONFIG_BYTES) {
      return { data: null, error: new OverlayTooLargeError(`Overlay ${sceneId} has more than ${MAX_OVERLAY_CONFIG_BYTES} bytes of item settings`) };
    }
    items.push(...data);
    if (data.length < PLAYBACK_PAGE_SIZE) break;
    last = data.at(-1)!.id;
  }
  return { data: items.sort((a, b) => a.z_index - b.z_index), error: null };
}

/** What the overlay page needs to render a scene. It is sent to the browser, so keep it to that. */
export const OVERLAY_SCENE_PLAYBACK_COLUMNS =
  "id, user_id, name, slug, subscriber_token, width, height, render_mode, is_active, created_at, updated_at" as const;

/** Same filters as getActiveOverlaySceneBySlug but `.maybeSingle()` — missing slug is not an error row */
export async function getActiveOverlaySceneBySlugMaybe(client: DBClient, slug: string) {
  return client
    .from("overlay_scenes")
    .select(OVERLAY_SCENE_PLAYBACK_COLUMNS)
    .eq("slug", slug)
    .eq("is_active", true)
    .maybeSingle();
}

/** The same scene by its subscriber token, for a page that is already open. */
export async function getActiveOverlaySceneBySubscriberToken(client: DBClient, token: string) {
  return client
    .from("overlay_scenes")
    .select(OVERLAY_SCENE_PLAYBACK_COLUMNS)
    .eq("subscriber_token", token)
    .eq("is_active", true)
    .maybeSingle();
}

/** Whether an item sits in the given scene; the overlay API's ownership check. */
export async function overlayItemBelongsToScene(client: DBClient, itemId: string, sceneId: string): Promise<boolean> {
  const { data } = await client
    .from("overlay_items")
    .select("id")
    .eq("id", itemId)
    .eq("scene_id", sceneId)
    .maybeSingle();
  return !!data;
}

export async function getOverlayItemById(client: DBClient, itemId: string, sceneId: string) {
  return client
    .from("overlay_items")
    .select("*")
    .eq("id", itemId)
    .eq("scene_id", sceneId)
    .single();
}

export async function deleteOverlayItemsByIds(client: DBClient, ids: string[]) {
  return client.from("overlay_items").delete().in("id", ids);
}

export async function updateOverlayItemData(
  client: DBClient,
  id: string,
  data: Database["public"]["Tables"]["overlay_items"]["Update"]
) {
  return client.from("overlay_items").update(data).eq("id", id);
}

export async function insertOverlayItemsReturningIds(
  client: DBClient,
  items: Database["public"]["Tables"]["overlay_items"]["Insert"][]
) {
  return client.from("overlay_items").insert(items).select("id");
}

/** Insert that hands back the full rows, so a save can answer without re-reading the scene. */
export async function insertOverlayItemsReturningRows(
  client: DBClient,
  items: Database["public"]["Tables"]["overlay_items"]["Insert"][]
) {
  return client.from("overlay_items").insert(items).select("*");
}

/**
 * Writes changed items of one save in a single request. Every row must carry
 * the same keys (bulk upsert sets a missing key to null) and an id the caller
 * has read from the scene, so the conflict path is the one taken.
 */
export async function upsertOverlayItemsReturningRows(
  client: DBClient,
  items: Array<Database["public"]["Tables"]["overlay_items"]["Insert"] & { id: string }>
) {
  return client.from("overlay_items").upsert(items, { onConflict: "id" }).select("*");
}

export async function insertOverlayItems(
  client: DBClient,
  items: Database["public"]["Tables"]["overlay_items"]["Insert"][]
) {
  return client.from("overlay_items").insert(items);
}

type OverlayItemGroupInsert = Database["public"]["Tables"]["overlay_item_groups"]["Insert"];

/** The editor's user groups for a scene. The live overlay never reads these. */
export async function getOverlayItemGroups(client: DBClient, sceneId: string) {
  return client.from("overlay_item_groups").select("*").eq("scene_id", sceneId);
}

/** Groups carry editor-made ids, so a save writes new and changed ones in one upsert. */
export async function upsertOverlayItemGroups(client: DBClient, groups: OverlayItemGroupInsert[]) {
  return client.from("overlay_item_groups").upsert(groups, { onConflict: "id" });
}

export async function insertOverlayItemGroups(client: DBClient, groups: OverlayItemGroupInsert[]) {
  return client.from("overlay_item_groups").insert(groups);
}

export async function deleteOverlayItemGroupsByIds(client: DBClient, sceneId: string, ids: string[]) {
  return client.from("overlay_item_groups").delete().eq("scene_id", sceneId).in("id", ids);
}

export async function getOverlaySceneBySubscriberToken(client: DBClient, token: string) {
  return client
    .from("overlay_scenes")
    .select("id, user_id")
    .eq("subscriber_token", token)
    .maybeSingle();
}

/** What a widget's own token is checked against: the scene's owner and its current token. */
export const OVERLAY_SCENE_WIDGET_AUTH_COLUMNS = "id, user_id, subscriber_token" as const;

/** Service role only (web-overlay's widget API): the scene a widget token names. */
export async function getOverlaySceneWidgetAuth(client: DBClient, sceneId: string) {
  return client.from("overlay_scenes").select(OVERLAY_SCENE_WIDGET_AUTH_COLUMNS).eq("id", sceneId).maybeSingle();
}

/**
 * Service role only (web-overlay's widget API): the placed item a widget token
 * names, with its scene. No row when the item is gone or sits in another scene.
 */
export async function getOverlayItemWidgetAuth(client: DBClient, itemId: string, sceneId: string) {
  return client
    .from("overlay_items")
    .select(`id, type, scene:overlay_scenes!overlay_items_scene_id_fkey!inner(${OVERLAY_SCENE_WIDGET_AUTH_COLUMNS})`)
    .eq("id", itemId)
    .eq("scene_id", sceneId)
    .maybeSingle();
}

/** What an open overlay link is checked against: whose scene it is, and which elements are in it. */
const OVERLAY_ROOM_COLUMNS =
  "id, user_id, subscriber_token, items:overlay_items!overlay_items_scene_id_fkey(type, widget_id:config->>widget_id)" as const;

/** ws-server, when an overlay link opens: its scene, or null for a link that isn't one. */
export async function getOverlayRoom(client: DBClient, token: string) {
  return client.from("overlay_scenes").select(OVERLAY_ROOM_COLUMNS).eq("subscriber_token", token).maybeSingle();
}

/** ws-server's re-check of open overlay links: the scenes of the ones that still exist. */
export async function selectOverlayRooms(client: DBClient, tokens: string[]) {
  return client.from("overlay_scenes").select(OVERLAY_ROOM_COLUMNS).in("subscriber_token", tokens);
}

export async function getLatestSubscriberToken(client: DBClient, userId: string) {
  return client
    .from("overlay_scenes")
    .select("subscriber_token")
    .eq("user_id", userId)
    .order("updated_at", { ascending: false })
    .limit(1)
    .maybeSingle();
}

/**
 * Gives a scene a new URL and a new subscriber token in one write. Only the
 * service role may change these two columns, so `client` must be an admin
 * client; the user_id filter is what keeps it to the caller's own scene.
 */
export async function updateSceneUrlCredentials(
  client: DBClient,
  sceneId: string,
  userId: string,
  credentials: { slug: string; subscriber_token: string },
) {
  return client
    .from("overlay_scenes")
    .update(credentials)
    .eq("id", sceneId)
    .eq("user_id", userId)
    .select("slug")
    .single();
}
