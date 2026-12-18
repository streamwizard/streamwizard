import { supabase } from "@repo/supabase";
import { LIVE_DIAGNOSTICS_BUCKET } from "@repo/supabase/queries/live/diagnostics";

// The private live-diagnostics bucket: <user_id>/<ref>/<file name>, written
// and removed with the service-role client.

const PAGE = 1000;

const bucket = () => supabase.storage.from(LIVE_DIAGNOSTICS_BUCKET);

export interface StoredObject {
  path: string;
  /** ms since epoch; NaN when storage gave no time. */
  createdAt: number;
}

export async function uploadDiagnosticsFile(path: string, body: Blob): Promise<void> {
  const { error } = await bucket().upload(path, body, { contentType: "application/gzip", upsert: false });
  if (error) throw error;
}

export async function removeDiagnosticsObjects(paths: string[]): Promise<void> {
  for (let i = 0; i < paths.length; i += PAGE) {
    const { error } = await bucket().remove(paths.slice(i, i + PAGE));
    if (error) throw error;
  }
}

/** Every entry directly under `prefix` ("" for the top), folders included. */
async function listFolder(prefix: string): Promise<{ name: string; created_at?: string | null }[]> {
  const entries: { name: string; created_at?: string | null }[] = [];
  for (let offset = 0; ; offset += PAGE) {
    const { data, error } = await bucket().list(prefix, { limit: PAGE, offset });
    if (error) throw error;
    entries.push(...(data ?? []));
    if (!data || data.length < PAGE) return entries;
  }
}

/** The objects of one user (`userId`) or of everyone (no argument). */
export async function listDiagnosticsObjects(userId?: string): Promise<StoredObject[]> {
  const users = userId ? [userId] : (await listFolder("")).map((e) => e.name);
  const objects: StoredObject[] = [];
  for (const user of users) {
    for (const ref of await listFolder(user)) {
      for (const file of await listFolder(`${user}/${ref.name}`)) {
        objects.push({ path: `${user}/${ref.name}/${file.name}`, createdAt: Date.parse(file.created_at ?? "") });
      }
    }
  }
  return objects;
}

/** Account deletion: the rows cascade away with the user, the objects go here. */
export async function deleteUserDiagnostics(userId: string): Promise<void> {
  const objects = await listDiagnosticsObjects(userId);
  if (objects.length > 0) await removeDiagnosticsObjects(objects.map((o) => o.path));
}
