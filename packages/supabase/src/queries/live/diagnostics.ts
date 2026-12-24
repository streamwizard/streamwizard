import type { SupabaseClient } from "@supabase/supabase-js";
import { codeOnlyError } from "../../lib/code-only-error";
import { withMetrics } from "../../lib/with-metrics";
import type { Database } from "../../types/supabase";

// The rows of the diagnostics bundles that users send from the StreamWizard
// Live app, for rest-api and web-admin (service-role client). The files are in
// ./diagnostics-files.

type DBClient = SupabaseClient<Database>;
type LiveDiagnosticsRow = Database["public"]["Tables"]["live_diagnostics"]["Row"];

/** One file of a bundle. rest-api checks these before it writes them, so reads
 *  take the column as it is. A type and not an interface, to fit a jsonb column. */
export type LiveDiagnosticsFile = {
  name: string;
  kind: string;
  /** Of the gzip. */
  size_bytes: number;
  /** Epoch ms of the first and last line, when the phone knows them. */
  from_ms: number | null;
  to_ms: number | null;
};

type WithFiles<Row> = Omit<Row, "files"> & { files: LiveDiagnosticsFile[] };

export type LiveDiagnosticsInsert = WithFiles<
  Pick<LiveDiagnosticsRow, "ref" | "user_id" | "app_version" | "device" | "android" | "note" | "includes_location" | "files" | "size_bytes">
>;

const insertRow = withMetrics("live_diagnostics", "insert", async (client: DBClient, row: LiveDiagnosticsInsert) =>
  client.from("live_diagnostics").insert(row),
);

/** Adds a bundle's row. "ref_taken" when another bundle has the reference id.
 *  Throws on error, with the code only: the row holds the user's note. */
export async function insertLiveDiagnostics(client: DBClient, row: LiveDiagnosticsInsert): Promise<"stored" | "ref_taken"> {
  const { error } = await insertRow(client, row);
  if (error?.code === "23505") return "ref_taken";
  if (error) throw codeOnlyError(error);
  return "stored";
}

export type ExpiredLiveDiagnostics = WithFiles<Pick<LiveDiagnosticsRow, "id" | "ref" | "user_id" | "files">>;

const selectExpired = withMetrics("live_diagnostics", "select", async (client: DBClient, now: string, limit: number) =>
  client.from("live_diagnostics").select("id, ref, user_id, files").lt("expires_at", now).order("expires_at").limit(limit),
);

/** Bundles that expired before `now`, oldest first. Throws on error. */
export async function listExpiredLiveDiagnostics(client: DBClient, now: Date, limit: number): Promise<ExpiredLiveDiagnostics[]> {
  const { data, error } = await selectExpired(client, now.toISOString(), limit);
  if (error) throw error;
  return (data ?? []) as ExpiredLiveDiagnostics[];
}

const deleteRows = withMetrics("live_diagnostics", "delete", async (client: DBClient, ids: string[]) =>
  client.from("live_diagnostics").delete().in("id", ids),
);

/** Deletes the rows; their files go first (./diagnostics-files). Throws on error. */
export async function deleteLiveDiagnostics(client: DBClient, ids: string[]): Promise<void> {
  const { error } = await deleteRows(client, ids);
  if (error) throw error;
}

const selectRefs = withMetrics("live_diagnostics", "select", async (client: DBClient, refs: string[]) =>
  client.from("live_diagnostics").select("ref").in("ref", refs),
);

/** Which of `refs` have a row. Throws on error. */
export async function listExistingLiveDiagnosticsRefs(client: DBClient, refs: string[]): Promise<string[]> {
  const { data, error } = await selectRefs(client, refs);
  if (error) throw error;
  return (data ?? []).map((row) => row.ref);
}

/** What opening a bundle needs: whose it is, when it was sent and its files. */
export type LiveDiagnosticsBundle = WithFiles<Pick<LiveDiagnosticsRow, "user_id" | "files" | "created_at">>;

const selectByRef = withMetrics("live_diagnostics", "select", async (client: DBClient, ref: string) =>
  client.from("live_diagnostics").select("user_id, files, created_at").eq("ref", ref).maybeSingle(),
);

/** The bundle with this reference id, or null. Throws on error. */
export async function getLiveDiagnosticsByRef(client: DBClient, ref: string): Promise<LiveDiagnosticsBundle | null> {
  const { data, error } = await selectByRef(client, ref);
  if (error) throw error;
  return data as LiveDiagnosticsBundle | null;
}

/** A bundle as staff see it, with its user's name and email. */
export type LiveDiagnosticsListRow = WithFiles<LiveDiagnosticsRow> & { user: { name: string; email: string | null } | null };

const selectList = withMetrics(
  "live_diagnostics",
  "select",
  async (client: DBClient, filter: { ref?: string; userId?: string }, limit: number) => {
    let query = client.from("live_diagnostics").select("*, user:users(name, email)");
    if (filter.ref !== undefined) query = query.eq("ref", filter.ref);
    if (filter.userId !== undefined) query = query.eq("user_id", filter.userId);
    return query.order("created_at", { ascending: false }).limit(limit);
  },
);

/** The newest bundles, newest first: everyone's, one user's, or the one with `ref`. Throws on error. */
export async function listLiveDiagnostics(
  client: DBClient,
  filter: { ref?: string; userId?: string },
  limit: number,
): Promise<LiveDiagnosticsListRow[]> {
  const { data, error } = await selectList(client, filter, limit);
  if (error) throw error;
  return (data ?? []) as LiveDiagnosticsListRow[];
}
