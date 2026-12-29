import { supabase } from "@repo/supabase";
import { confirmUserAsset, reserveUserAsset, selectUserAsset } from "@repo/supabase/queries/assets/assets";
import { getUserAssetQuotaMb } from "@repo/supabase/queries/subscriptions/subscriptions";
import { getWorkflowWaitUser } from "@repo/supabase/queries/workflows/waits";
import type { AssetEnvironment } from "@repo/storage/asset-key";
import { PHOTO_EVENT } from "@repo/workflows/waits/waits";
import { env } from "@/env";
import { r2 } from "@/lib/r2";
import { workflowIntake } from "@/modules/workflows/intake";
import { createPhotoSaver } from "./save-photo";

/** Postgres: a row with this id is there already. */
const DUPLICATE = "23505";

export const photoWait = (photoId: string) => getWorkflowWaitUser(supabase, photoId, PHOTO_EVENT);

async function readyKey(photoId: string, userId: string): Promise<string | null> {
  const { data, error } = await selectUserAsset(supabase, photoId, userId);
  if (error) throw error;
  return data?.status === "ready" ? data.key : null;
}

/** savePhoto on the real database, storage and workflow engine. */
export const saveStreamPhoto = createPhotoSaver({
  environment: (env.APP_ENV || env.NODE_ENV) as AssetEnvironment,
  storage: r2,
  quotaMb: (userId) => getUserAssetQuotaMb(supabase, userId),
  readyKey,
  reserve: async (input) => {
    const { data, error } = await reserveUserAsset(supabase, input);
    if (error && error.code !== DUPLICATE) throw error;
    return error ? true : data === true;
  },
  confirm: async (input) => {
    const { data, error } = await confirmUserAsset(supabase, input);
    if (error) throw error;
    return data;
  },
  handIn: (userId, event) => workflowIntake?.handIn(userId, event) ?? Promise.resolve(false),
});
