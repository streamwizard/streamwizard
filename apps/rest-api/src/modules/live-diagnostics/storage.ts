import { supabase } from "@repo/supabase";
import {
  deleteUserLiveDiagnosticsObjects,
  LIVE_DIAGNOSTICS_BUCKET,
  listLiveDiagnosticsObjects,
  type LiveDiagnosticsObject,
  removeLiveDiagnosticsObjects,
} from "@repo/supabase/queries/live/diagnostics";

// The private live-diagnostics bucket: <user_id>/<ref>/<file name>, written
// and removed with the service-role client. The listing lives in
// @repo/supabase so the web apps' account deletion shares it.

export type StoredObject = LiveDiagnosticsObject;

export async function uploadDiagnosticsFile(path: string, body: Blob): Promise<void> {
  const { error } = await supabase.storage.from(LIVE_DIAGNOSTICS_BUCKET).upload(path, body, { contentType: "application/gzip", upsert: false });
  if (error) throw error;
}

export const removeDiagnosticsObjects = (paths: string[]) => removeLiveDiagnosticsObjects(supabase, paths);

/** The objects of one user (`userId`) or of everyone (no argument). */
export const listDiagnosticsObjects = (userId?: string) => listLiveDiagnosticsObjects(supabase, userId);

/** Account deletion: the rows cascade away with the user, the objects go here. */
export const deleteUserDiagnostics = (userId: string) => deleteUserLiveDiagnosticsObjects(supabase, userId);
