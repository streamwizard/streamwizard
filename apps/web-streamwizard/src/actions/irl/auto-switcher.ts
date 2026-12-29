"use server";

import {
  pinnedStreamKey,
  updateAutoSwitcherPreset,
  updateSceneOverride,
  upsertAutoSwitcherConfig as upsertConfigRow,
  type AutoSwitcherConfigRow,
} from "@repo/supabase/queries/irl/auto-switcher";
import {
  autoSwitcherFormSchema,
  autoSwitcherFormToRow,
  autoSwitcherPresetFormSchema,
  autoSwitcherPresetToRow,
  PINNED_KEY_GONE,
  type AutoSwitcherFormValues,
  type AutoSwitcherPresetFormValues,
} from "@repo/schemas/auto-switcher/form";
import { reportError } from "@repo/sentry";
import { reportActionError } from "@/lib/action-error";
import { track } from "@/lib/tracking/track";
import { broadcastToUser } from "@repo/ws-client";
import { env } from "@/lib/env";
import { tryAuthContext } from "@/lib/auth";
import { getCloudObsAccess, NO_CLOUD_OBS_PLAN } from "@/lib/obs/cloud-obs-access";
import { planRefusal } from "@/lib/plan-refusal";
import { sceneOverrideSchema } from "@/schemas/auto-switcher";

// Every write ends with a push through ws-server /internal/broadcast so the
// engine reacts within ~1s. The DB row stays the source of truth: if the push
// fails (or ws-server pushes aren't configured here) the engine's periodic re-fetch
// picks the change up within 5 minutes (LoaderTiming in
// crates/switcher/src/configs.rs), or sooner when its feed reconnects — so push
// failures never fail the save.
async function pushConfigToEngine(row: AutoSwitcherConfigRow): Promise<void> {
  const result = await broadcastToUser(row.user_id, "streamwizard.auto_switcher_config", row, { wsServerUrl: env.WS_SERVER_URL });
  if (!result.ok && (result.reason === "network" || result.reason === "signing")) {
    reportError(result.error, "auto-switcher: config push");
  }
}

/** Why this user may not change the switcher now, or null when their plan allows it. */
function cloudObsRefusal(supabase: Parameters<typeof getCloudObsAccess>[0]): Promise<string | null> {
  return planRefusal(async () => (await getCloudObsAccess(supabase)).canInteract, NO_CLOUD_OBS_PLAN);
}

export async function upsertAutoSwitcherConfig(
  values: AutoSwitcherFormValues,
): Promise<{ ok: boolean; data?: AutoSwitcherConfigRow; error?: string }> {
  const ctx = await tryAuthContext();
  if (!ctx) return { ok: false, error: "Not signed in" };
  const { supabase, user } = ctx;

  const parsed = autoSwitcherFormSchema.safeParse(values);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? "Invalid settings" };
  }
  const refusal = await cloudObsRefusal(supabase);
  if (refusal) return { ok: false, error: refusal };

  const camera = await pinnedStreamKey(supabase, user.id, parsed.data.pinned_stream_key_id);
  if (camera.problem === "missing") return { ok: false, error: PINNED_KEY_GONE };
  if (camera.problem === "failed") {
    reportActionError(camera.error, "auto-switcher: pin lookup");
    return { ok: false, error: "Could not save settings" };
  }

  const { data, error } = await upsertConfigRow(supabase, user.id, {
    ...autoSwitcherFormToRow(parsed.data),
    ...camera.pin,
  });
  if (error) {
    reportActionError(error, "auto-switcher: upsert");
    return { ok: false, error: "Could not save settings" };
  }

  await pushConfigToEngine(data);
  await track("auto_switcher_config_saved", {}, user);
  // The saved row goes back to the caller so client state (the deck's switcher
  // tab) can refresh without a page load.
  return { ok: true, data };
}

/**
 * The phone deck's save: only the place and the custom values (and the old
 * columns that follow from them), so an open deck cannot put back old scenes,
 * chat templates or the pin. Needs an existing row.
 */
export async function saveAutoSwitcherPreset(
  values: AutoSwitcherPresetFormValues,
): Promise<{ ok: boolean; data?: AutoSwitcherConfigRow; error?: string }> {
  const ctx = await tryAuthContext();
  if (!ctx) return { ok: false, error: "Not signed in" };
  const { supabase, user } = ctx;

  const parsed = autoSwitcherPresetFormSchema.safeParse(values);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? "Invalid settings" };
  }
  const refusal = await cloudObsRefusal(supabase);
  if (refusal) return { ok: false, error: refusal };

  const { data, error } = await updateAutoSwitcherPreset(supabase, user.id, autoSwitcherPresetToRow(parsed.data));
  if (error) {
    reportActionError(error, "auto-switcher: preset update");
    return { ok: false, error: "Could not save settings" };
  }
  if (!data) {
    return {
      ok: false,
      error: "Your switcher setup is missing something (a scene, most likely). Open the auto switcher tab on the dashboard to finish it, then this saves fine.",
    };
  }

  await pushConfigToEngine(data);
  await track("auto_switcher_config_saved", {}, user);
  return { ok: true, data };
}

export async function setSceneOverride(
  sceneUuid: string,
  sceneName: string | null,
  durationMinutes: number | null,
): Promise<{ ok: boolean; data?: AutoSwitcherConfigRow; error?: string }> {
  // tryAuthContext's getUser refreshes an expired session (and distinguishes
  // "logged out" from "no config row") -- the deck stays open for hours on a
  // phone, so a stale cookie is a real path here, not an edge case.
  const ctx = await tryAuthContext();
  if (!ctx) return { ok: false, error: "Session expired. Refresh the page." };
  const { supabase, user } = ctx;

  const parsed = sceneOverrideSchema.safeParse({ sceneUuid, sceneName, durationMinutes });
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Invalid scene" };
  const override = parsed.data;
  const refusal = await cloudObsRefusal(supabase);
  if (refusal) return { ok: false, error: refusal };

  const { data, error } = await updateSceneOverride(supabase, user.id, {
    override_scene_uuid: override.sceneUuid,
    override_scene_name: override.sceneName,
    override_expires_at: override.durationMinutes
      ? new Date(Date.now() + override.durationMinutes * 60_000).toISOString()
      : null,
  });
  if (error || !data) {
    reportActionError(error, "auto-switcher: override set");
    return { ok: false, error: error ? "Could not set the override. Try again?" : "Save your switcher settings first" };
  }

  await pushConfigToEngine(data);
  await track("scene_override_set", { timed: override.durationMinutes !== null }, user);
  return { ok: true, data };
}

export async function clearSceneOverride(): Promise<{ ok: boolean; data?: AutoSwitcherConfigRow; error?: string }> {
  const ctx = await tryAuthContext();
  if (!ctx) return { ok: false, error: "Session expired. Refresh the page." };
  const { supabase, user } = ctx;

  const { data, error } = await updateSceneOverride(supabase, user.id, {
    override_scene_uuid: null,
    override_scene_name: null,
    override_expires_at: null,
  });
  if (error || !data) {
    reportActionError(error, "auto-switcher: override clear");
    return { ok: false, error: error ? "Could not clear the override. Try again?" : "Could not clear the override" };
  }

  await pushConfigToEngine(data);
  await track("scene_override_cleared", {}, user);
  return { ok: true, data };
}
