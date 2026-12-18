import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types/supabase";

// StreamWizard Live diagnostics bundles (SWIRL-497). Service role only: no
// user policies on live_diagnostics, and the secret reads below touch
// tables that hold stream keys and encrypted secrets.

type DBClient = SupabaseClient<Database>;

export const LIVE_DIAGNOSTICS_BUCKET = "live-diagnostics";

// A type, not an interface: it must fit the jsonb column's Json type.
export type LiveDiagnosticsFile = {
  name: string;
  kind: string;
  size_bytes: number;
  from_ms: number | null;
  to_ms: number | null;
};

export interface LiveDiagnosticsInsert {
  ref: string;
  user_id: string;
  app_version: string;
  device: string;
  android: string;
  note: string | null;
  includes_location: boolean;
  files: LiveDiagnosticsFile[];
  size_bytes: number;
}

/** One bundle as the staff page lists it, with its user's name and email. */
export interface LiveDiagnosticsListRow {
  id: string;
  ref: string;
  user_id: string;
  created_at: string;
  expires_at: string;
  app_version: string;
  device: string;
  android: string;
  note: string | null;
  includes_location: boolean;
  files: LiveDiagnosticsFile[];
  size_bytes: number;
  user: { name: string; email: string | null } | null;
}

/** The storage path of one file of a bundle. */
export const liveDiagnosticsPath = (userId: string, ref: string, name: string) => `${userId}/${ref}/${name}`;

export function insertLiveDiagnostics(client: DBClient, row: LiveDiagnosticsInsert) {
  return client.from("live_diagnostics").insert(row);
}

/** Bundles past expires_at, oldest first, with what is needed to remove their objects. */
export function listExpiredLiveDiagnostics(client: DBClient, nowIso: string, limit: number) {
  return client
    .from("live_diagnostics")
    .select("id, ref, user_id, files")
    .lt("expires_at", nowIso)
    .order("expires_at")
    .limit(limit);
}

export function deleteLiveDiagnosticsByIds(client: DBClient, ids: string[]) {
  return client.from("live_diagnostics").delete().in("id", ids);
}

/** Which of `refs` still have a row. */
export function listExistingLiveDiagnosticsRefs(client: DBClient, refs: string[]) {
  return client.from("live_diagnostics").select("ref").in("ref", refs);
}

/** One bundle's owner and file list, for a staff download. */
export function getLiveDiagnosticsByRef(client: DBClient, ref: string) {
  return client.from("live_diagnostics").select("user_id, files").eq("ref", ref).maybeSingle();
}

/** The staff list: newest first, or the one bundle with `ref`. */
export async function listLiveDiagnostics(client: DBClient, ref: string | null, limit: number): Promise<LiveDiagnosticsListRow[]> {
  let query = client
    .from("live_diagnostics")
    .select("id, ref, user_id, created_at, expires_at, app_version, device, android, note, includes_location, files, size_bytes, user:users(name, email)")
    .order("created_at", { ascending: false })
    .limit(limit);
  if (ref) query = query.eq("ref", ref);
  const { data, error } = await query;
  if (error) throw error;
  return (data ?? []) as unknown as LiveDiagnosticsListRow[];
}

export interface EncryptedSecret {
  ciphertext: string;
  iv: string;
  tag: string;
}

export interface LiveDiagnosticsSecretRows {
  /** Stream keys and output keys, as stored. */
  plain: string[];
  /** Open live and plugin session secrets, Cloud OBS websocket and VNC passwords. */
  encrypted: EncryptedSecret[];
}

/**
 * Every secret of the user a diagnostics file must not hold: ingest stream
 * and output keys, the secrets of sessions that have not expired, and the
 * Cloud OBS passwords. Throws on any read error: a bundle is never stored
 * unchecked.
 */
export async function getLiveDiagnosticsSecretRows(client: DBClient, userId: string, nowIso: string): Promise<LiveDiagnosticsSecretRows> {
  const [streamKeys, outputKeys, liveSessions, pluginSessions, instances] = await Promise.all([
    client.from("ingest_stream_keys").select("stream_key").eq("user_id", userId),
    client.from("ingest_output_keys").select("output_key").eq("user_id", userId),
    client.from("live_sessions").select("secret_ciphertext, secret_iv, secret_tag").eq("user_id", userId).gt("expires_at", nowIso),
    client.from("plugin_sessions").select("secret_ciphertext, secret_iv, secret_tag").eq("user_id", userId).gt("expires_at", nowIso),
    client
      .from("obs_instances")
      .select("obs_ws_password_ciphertext, obs_ws_password_iv, obs_ws_password_tag, vnc_password_ciphertext, vnc_password_iv, vnc_password_tag")
      .eq("user_id", userId),
  ]);
  for (const result of [streamKeys, outputKeys, liveSessions, pluginSessions, instances]) {
    if (result.error) throw result.error;
  }

  const encrypted: EncryptedSecret[] = [];
  const add = (ciphertext: string | null, iv: string | null, tag: string | null) => {
    if (ciphertext && iv && tag) encrypted.push({ ciphertext, iv, tag });
  };
  for (const s of [...(liveSessions.data ?? []), ...(pluginSessions.data ?? [])]) add(s.secret_ciphertext, s.secret_iv, s.secret_tag);
  for (const i of instances.data ?? []) {
    add(i.obs_ws_password_ciphertext, i.obs_ws_password_iv, i.obs_ws_password_tag);
    add(i.vnc_password_ciphertext, i.vnc_password_iv, i.vnc_password_tag);
  }

  return {
    plain: [...(streamKeys.data ?? []).map((r) => r.stream_key), ...(outputKeys.data ?? []).map((r) => r.output_key)],
    encrypted,
  };
}
