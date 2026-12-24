import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types/supabase";

// The files of the diagnostics bundles in the private bucket live-diagnostics,
// at <user id>/<reference id>/<file name>. Service-role client only. The rows
// are in ./diagnostics.

type DBClient = SupabaseClient<Database>;

/** Storage lists and removes at most this many files per call. */
const PAGE = 1000;

const bucket = (client: DBClient) => client.storage.from("live-diagnostics");

/** Where a file of a bundle is. `name` must come from the bundle's own file list. */
export const liveDiagnosticsPath = (userId: string, ref: string, name: string) => `${userId}/${ref}/${name}`;

/**
 * Stores one gzip file. Throws on error, also when there is a file already.
 * The type goes on the body: with a Blob, storage-js sends the Blob's own type,
 * which is what the phone said, and not its contentType option.
 */
export async function uploadLiveDiagnosticsFile(client: DBClient, path: string, body: Blob): Promise<void> {
  const { error } = await bucket(client).upload(path, body.slice(0, body.size, "application/gzip"), { upsert: false });
  if (error) throw error;
}

/** One gzip file. Throws on error, also when it isn't there. */
export async function downloadLiveDiagnosticsFile(client: DBClient, path: string): Promise<Blob> {
  const { data, error } = await bucket(client).download(path);
  if (error) throw error;
  return data;
}

/** A link that downloads the file as `name` for `seconds`. Throws on error. */
export async function signLiveDiagnosticsFile(client: DBClient, path: string, name: string, seconds: number): Promise<string> {
  const { data, error } = await bucket(client).createSignedUrl(path, seconds, { download: name });
  if (error) throw error;
  return data.signedUrl;
}

/** Every entry right under `prefix` ("" for the top), folders too. */
async function listFolder(client: DBClient, prefix: string): Promise<{ name: string; created_at?: string | null }[]> {
  const entries: { name: string; created_at?: string | null }[] = [];
  for (let offset = 0; ; offset += PAGE) {
    const { data, error } = await bucket(client).list(prefix, { limit: PAGE, offset });
    if (error) throw error;
    entries.push(...data);
    if (data.length < PAGE) return entries;
  }
}

export interface StoredDiagnosticsFile {
  path: string;
  /** Epoch ms; NaN when storage gave no time. */
  createdAt: number;
}

/**
 * The files of one user, or of everyone without `userId`. Asks storage once per
 * bundle, so an aborted `signal` ends it early with what it found so far. Throws
 * on error.
 */
export async function listLiveDiagnosticsFiles(client: DBClient, userId?: string, signal?: AbortSignal): Promise<StoredDiagnosticsFile[]> {
  const users = userId === undefined ? (await listFolder(client, "")).map((entry) => entry.name) : [userId];
  const files: StoredDiagnosticsFile[] = [];
  for (const user of users) {
    if (signal?.aborted) break;
    for (const ref of await listFolder(client, user)) {
      if (signal?.aborted) break;
      for (const file of await listFolder(client, `${user}/${ref.name}`)) {
        files.push({ path: liveDiagnosticsPath(user, ref.name, file.name), createdAt: Date.parse(file.created_at ?? "") });
      }
    }
  }
  return files;
}

/** Throws on error. A file that is already gone is fine. */
export async function removeLiveDiagnosticsFiles(client: DBClient, paths: string[]): Promise<void> {
  for (let from = 0; from < paths.length; from += PAGE) {
    const { error } = await bucket(client).remove(paths.slice(from, from + PAGE));
    if (error) throw error;
  }
}

/** For an account deletion, which deletes the rows itself. Throws on error. */
export async function deleteLiveDiagnosticsFilesOfUser(client: DBClient, userId: string): Promise<void> {
  const files = await listLiveDiagnosticsFiles(client, userId);
  await removeLiveDiagnosticsFiles(client, files.map((file) => file.path));
}
