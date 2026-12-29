import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types/supabase";
import { fetchAllPages } from "../../lib/fetch-all-pages";
import { withMetrics } from "../../lib/with-metrics";

type DBClient = SupabaseClient<Database>;

const TABLE = "obs_auto_switcher_configs";

export type AutoSwitcherConfigRow = Database["public"]["Tables"]["obs_auto_switcher_configs"]["Row"];
export type AutoSwitcherConfigInsert = Database["public"]["Tables"]["obs_auto_switcher_configs"]["Insert"];

/**
 * Reads a streamer's switcher config.
 *
 * `userId` is optional so an RLS-scoped client (the dashboard, where the
 * policy already pins the row to the signed-in user) can call this without
 * repeating the filter; the service-role client (web-admin) passes it.
 */
export const selectAutoSwitcherConfig = withMetrics(
  TABLE,
  "select",
  async (client: DBClient, userId?: string) => {
    const query = client.from(TABLE).select("*");
    return userId ? query.eq("user_id", userId).maybeSingle() : query.maybeSingle();
  },
);

export const upsertAutoSwitcherConfig = withMetrics(
  TABLE,
  "upsert",
  async (client: DBClient, userId: string, values: Omit<AutoSwitcherConfigInsert, "user_id">) =>
    client
      .from(TABLE)
      .upsert({ user_id: userId, ...values })
      .select()
      .single(),
);

/** The place and the custom values, with the old columns that follow from them (autoSwitcherPresetToRow). */
export type AutoSwitcherPresetUpdate = Required<
  Pick<
    AutoSwitcherConfigInsert,
    "preset" | "custom_settings" | "mode" | "sensitivity_preset" | "advanced_thresholds"
  >
>;

/**
 * Writes only the place and the custom values of the user's existing row (the
 * phone deck edits nothing else). `data` is null when the user has no row, or,
 * with `ifUpdatedAt`, when the row changed since it was read (the phone app's
 * routes compute the new values from the row they read).
 */
export const updateAutoSwitcherPreset = withMetrics(
  TABLE,
  "update",
  async (
    client: DBClient,
    userId: string,
    values: AutoSwitcherPresetUpdate,
    ifUpdatedAt?: string,
  ) => {
    const query = client.from(TABLE).update(values).eq("user_id", userId);
    return (ifUpdatedAt ? query.eq("updated_at", ifUpdatedAt) : query).select().maybeSingle();
  },
);

export const updateSceneOverride = withMetrics(
  TABLE,
  "update",
  async (
    client: DBClient,
    userId: string,
    override: {
      override_scene_uuid: string | null;
      override_scene_name: string | null;
      override_expires_at: string | null;
    },
  ) => client.from(TABLE).update(override).eq("user_id", userId).select().maybeSingle(),
);

/**
 * Every streamer with the switcher turned on — the engine's reconcile pass.
 * Read in pages: the engine switches off whoever is missing from this list,
 * so it must never stop at max_rows. Throws when a page fails.
 */
export const selectEnabledAutoSwitcherConfigs = withMetrics(TABLE, "select", async (client: DBClient) => {
  const rows = await fetchAllPages((from, to) =>
    client.from(TABLE).select("*").eq("enabled", true).order("user_id").range(from, to),
  );
  return { data: rows, error: null };
});

/**
 * Clears a manual override without reading the row back. The engine only cares
 * whether the write succeeded; the dashboard uses `updateSceneOverride`, which
 * returns the row so it can push the new state to the overlay.
 */
export const clearSceneOverride = withMetrics(
  TABLE,
  "update",
  async (client: DBClient, userId: string) =>
    client
      .from(TABLE)
      .update({ override_scene_uuid: null, override_scene_name: null, override_expires_at: null })
      .eq("user_id", userId),
);

/**
 * Clears a hold only when it has expired (`expires_at` at or before `now`), in
 * one statement: a hold the user set after the switcher saw the old one expire
 * has a later expiry (at least a minute ahead) and is left alone. Returns
 * whether a row was cleared. `now` comes from the caller's clock.
 */
export const clearExpiredSceneOverride = withMetrics(
  TABLE,
  "update",
  async (client: DBClient, userId: string, now: Date) =>
    client
      .from(TABLE)
      .update({ override_scene_uuid: null, override_scene_name: null, override_expires_at: null })
      .eq("user_id", userId)
      .not("override_expires_at", "is", null)
      .lte("override_expires_at", now.toISOString())
      .select("user_id"),
);

const OUTAGES = "obs_auto_switcher_outages";

export type AutoSwitcherOutageRow = Pick<
  Database["public"]["Tables"]["obs_auto_switcher_outages"]["Row"],
  "user_id" | "since" | "camera"
>;

/** The outages that are going on, of one user or of all. Throws when the read fails. */
export const selectAutoSwitcherOutages = withMetrics(
  OUTAGES,
  "select",
  async (client: DBClient, userId?: string): Promise<{ data: AutoSwitcherOutageRow[]; error: null }> => {
    const rows = await fetchAllPages((from, to) => {
      const query = client.from(OUTAGES).select("user_id, since, camera");
      return (userId ? query.eq("user_id", userId) : query).order("user_id").range(from, to);
    });
    return { data: rows, error: null };
  },
);

/** Stores since when the user's stream is gone. */
export const upsertAutoSwitcherOutage = withMetrics(
  OUTAGES,
  "upsert",
  async (client: DBClient, outage: AutoSwitcherOutageRow) => client.from(OUTAGES).upsert(outage),
);

/** The user's stream is back, or was stopped. */
export const deleteAutoSwitcherOutage = withMetrics(OUTAGES, "delete", async (client: DBClient, userId: string) =>
  client.from(OUTAGES).delete().eq("user_id", userId),
);

/** The name of the user's stream key with this id. No data and no error: they have no such key. */
export const selectStreamKeyLabel = withMetrics(
  "ingest_stream_keys",
  "select",
  async (client: DBClient, userId: string, keyId: string) =>
    client.from("ingest_stream_keys").select("label").eq("user_id", userId).eq("id", keyId).maybeSingle(),
);

/** The camera pin as a config row stores it, or why it can't be: `missing` is a key the user doesn't have (any more). */
export async function pinnedStreamKey(
  client: DBClient,
  userId: string,
  keyId: string | null,
): Promise<
  | { pin: Pick<AutoSwitcherConfigRow, "pinned_stream_key_id" | "pinned_stream_key_label">; problem: null; error: null }
  | { pin: null; problem: "missing"; error: null }
  | { pin: null; problem: "failed"; error: { message: string } }
> {
  if (keyId === null) return { pin: { pinned_stream_key_id: null, pinned_stream_key_label: null }, problem: null, error: null };
  const { data, error } = await selectStreamKeyLabel(client, userId, keyId);
  if (error) return { pin: null, problem: "failed", error };
  if (!data) return { pin: null, problem: "missing", error: null };
  return { pin: { pinned_stream_key_id: keyId, pinned_stream_key_label: data.label }, problem: null, error: null };
}
