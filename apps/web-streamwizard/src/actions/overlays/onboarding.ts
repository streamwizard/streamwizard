"use server";

import { guidSchema } from "@repo/schemas/ids";
import { getOverlayTemplates as getTemplateRows } from "@repo/supabase/queries/overlays/templates";
import { getLatestOverlaySceneLink } from "@repo/supabase/queries/overlays/overlays";
import { hasOverlayLoadedInObs } from "@repo/supabase/queries/overlays/obs-loads";
import { tryAuthContext } from "@/lib/auth";
import { toActionError } from "@/lib/action-error";
import { OVERLAYS_ERROR_SCOPE } from "@/lib/overlays/overlay-items";

/**
 * What the onboarding wizard's overlay step offers: the starter templates,
 * and the overlay this user already has, if any, so someone who comes back
 * to the wizard doesn't end up with a second copy.
 */
export async function getOnboardingOverlayOptions() {
  const ctx = await tryAuthContext();
  if (!ctx) return { data: null, error: "Unauthorized" };

  const [templates, existing] = await Promise.all([
    getTemplateRows(ctx.supabase),
    getLatestOverlaySceneLink(ctx.supabase, ctx.user.id),
  ]);
  const error = templates.error ?? existing.error;
  if (error) {
    return { data: null, error: toActionError(error, OVERLAYS_ERROR_SCOPE, "Couldn't load the templates. Try again?") };
  }

  return {
    data: {
      templates: (templates.data ?? []).map((t) => ({
        slug: t.slug,
        name: t.name,
        description: t.description,
        render_mode: t.render_mode,
      })),
      // An inactive overlay renders nothing in OBS, so it would never tick.
      existing: existing.data?.is_active ? existing.data : null,
    },
    error: null,
  };
}

/**
 * Has this overlay loaded in OBS yet? Asked by the wizard's OBS step while the
 * streamer is setting up the Browser source. One primary-key read; RLS keeps
 * it to the caller's own overlays.
 */
export async function checkOverlayInObs(sceneId: string) {
  const ctx = await tryAuthContext();
  if (!ctx) return { loaded: false, error: "Unauthorized" };
  const parsed = guidSchema.safeParse(sceneId);
  if (!parsed.success) return { loaded: false, error: "Not found" };

  const { loaded, error } = await hasOverlayLoadedInObs(ctx.supabase, parsed.data);
  if (error) {
    return { loaded: false, error: toActionError(error, OVERLAYS_ERROR_SCOPE, "Couldn't check OBS. We'll keep trying.") };
  }
  return { loaded, error: null };
}
