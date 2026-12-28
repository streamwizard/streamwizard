"use server";

import { listAssetUses } from "@repo/supabase/queries/assets/uses";
import { createAdminClient } from "@repo/supabase/next/admin";
import type { z } from "zod";
import { toActionError } from "@/lib/action-error";
import { tryAuthContext } from "@/lib/auth";
import { toMediaUse } from "@/lib/media/media-uses";
import { findMediaUsesSchema } from "@/schemas/assets";
import type { MediaUse } from "@/types/media";

/** The overlays, widgets, workflows and Discord messages of the signed-in account that use one of these files. */
export async function findMediaUses(
  input: z.input<typeof findMediaUsesSchema>,
): Promise<{ data: MediaUse[] | null; error: string | null }> {
  const ctx = await tryAuthContext();
  if (!ctx) return { data: null, error: "Unauthorized" };
  const parsed = findMediaUsesSchema.safeParse(input);
  if (!parsed.success) return { data: null, error: "Can't tell which files to look for. Reload and try again." };

  try {
    const rows = await listAssetUses(createAdminClient(), { userId: ctx.user.id, assetIds: parsed.data.assetIds });
    return { data: rows.map(toMediaUse).filter((use) => use !== null), error: null };
  } catch (err) {
    return { data: null, error: toActionError(err, "actions/media-uses", "Couldn't check where it's used.") };
  }
}
