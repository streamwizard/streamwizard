import { reportError } from "@repo/sentry";
import { supabase } from "@repo/supabase";
import {
  clearExpiredSceneOverride,
  deleteAutoSwitcherOutage,
  selectAutoSwitcherConfig,
  selectAutoSwitcherOutages,
  selectEnabledAutoSwitcherConfigs,
  upsertAutoSwitcherOutage,
  type AutoSwitcherConfigRow,
} from "@repo/supabase/queries/irl/auto-switcher";
import {
  autoSwitcherLiveScenesSchema,
  resolveSettings,
  type AutoSwitcherSceneRef,
  type AutoSwitcherSettings,
} from "@repo/schemas/auto-switcher/settings";
import type { SwitcherOutage } from "@/modules/auto-switcher/schemas";

/**
 * What the switcher gets per user: scenes, resolved settings, pin, hold and
 * the features it drives. No chat templates (rest-api sends the notices) and
 * nothing secret. `low_scene` is null in the 2-scene model.
 */
export interface SwitcherConfig {
  user_id: string;
  live_scenes: AutoSwitcherSceneRef[];
  low_scene: AutoSwitcherSceneRef | null;
  offline_scene: AutoSwitcherSceneRef | null;
  preset: string;
  settings: AutoSwitcherSettings;
  pinned_stream_key_id: string | null;
  hold: { scene_uuid: string; scene_name: string | null; expires_at: string | null } | null;
  /** null when the warning source is off or not picked. */
  warning_source: { uuid: string | null; name: string | null } | null;
  /** null when auto stop is off. */
  auto_stop_minutes: number | null;
  /** What the switcher stored about an outage that is going on; it reads this only at its start. */
  outage: SwitcherOutage | null;
  updated_at: string;
}

const scene = (uuid: string | null, name: string | null): AutoSwitcherSceneRef | null => (uuid ? { uuid, name } : null);

export function toSwitcherConfig(row: AutoSwitcherConfigRow, outage: SwitcherOutage | null = null): SwitcherConfig {
  const live = autoSwitcherLiveScenesSchema.safeParse(row.live_scenes);
  return {
    user_id: row.user_id,
    live_scenes: live.success ? live.data : [],
    low_scene: row.scene_model === "three" ? scene(row.scene_degraded_uuid, row.scene_degraded_name) : null,
    offline_scene: scene(row.scene_offline_uuid, row.scene_offline_name),
    preset: row.preset,
    settings: resolveSettings(row.preset, row.custom_settings),
    pinned_stream_key_id: row.pinned_stream_key_id,
    hold: row.override_scene_uuid
      ? { scene_uuid: row.override_scene_uuid, scene_name: row.override_scene_name, expires_at: row.override_expires_at }
      : null,
    warning_source:
      row.warning_source_enabled && (row.warning_source_uuid || row.warning_source_name)
        ? { uuid: row.warning_source_uuid, name: row.warning_source_name }
        : null,
    auto_stop_minutes: row.auto_stop_enabled ? row.auto_stop_minutes : null,
    outage,
    updated_at: row.updated_at,
  };
}

/**
 * The outages that are going on, by user. The configs go out without them when
 * the read fails (a database without the table yet, too): the switcher then
 * counts auto stop from its own start, and still switches scenes.
 */
async function outagesByUser(userId?: string): Promise<Map<string, SwitcherOutage>> {
  try {
    const { data } = await selectAutoSwitcherOutages(supabase, userId);
    return new Map(data.map((o) => [o.user_id, { since: new Date(o.since).getTime(), camera: o.camera }]));
  } catch (error) {
    reportError(error, "auto-switcher.outages");
    return new Map();
  }
}

/** Keeps the user's outage for the switcher's next start; null: there is none. */
export async function storeOutage(userId: string, outage: SwitcherOutage | null): Promise<void> {
  const { error } = outage
    ? await upsertAutoSwitcherOutage(supabase, {
        user_id: userId,
        since: new Date(outage.since).toISOString(),
        camera: outage.camera,
      })
    : await deleteAutoSwitcherOutage(supabase, userId);
  if (error) throw new Error(`auto switcher outage: ${error.message}`);
}

/** Every enabled config. Throws when the read fails, so the caller answers 5xx instead of "nobody". */
export async function listSwitcherConfigs(): Promise<SwitcherConfig[]> {
  const [{ data }, outages] = await Promise.all([selectEnabledAutoSwitcherConfigs(supabase), outagesByUser()]);
  return data.map((row) => toSwitcherConfig(row, outages.get(row.user_id)));
}

/** The user's config row, or null. Throws when the read fails. */
export async function readConfigRow(userId: string): Promise<AutoSwitcherConfigRow | null> {
  const { data, error } = await selectAutoSwitcherConfig(supabase, userId);
  if (error) throw new Error(`auto switcher config: ${error.message}`);
  return data;
}

/** The user's config when the switcher is on for them, else null. */
export async function getSwitcherConfig(userId: string): Promise<SwitcherConfig | null> {
  const row = await readConfigRow(userId);
  if (!row?.enabled) return null;
  return toSwitcherConfig(row, (await outagesByUser(userId)).get(userId));
}

/** Clears the hold only if it has expired by `now`; true when one was cleared. */
export async function clearExpiredHold(userId: string, now: Date): Promise<boolean> {
  const { data, error } = await clearExpiredSceneOverride(supabase, userId, now);
  if (error) throw new Error(`auto switcher hold clear: ${error.message}`);
  return data.length > 0;
}
