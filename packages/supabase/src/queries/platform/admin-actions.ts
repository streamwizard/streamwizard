import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types/supabase";
import { getUserNames } from "../users/user";

type DBClient = SupabaseClient<Database>;

export type AdminActionInsert = Database["public"]["Tables"]["admin_actions"]["Insert"];

/** Adds one row to the admin log. Service role only. Throws when it doesn't land. */
export async function insertAdminAction(client: DBClient, row: AdminActionInsert): Promise<void> {
  const { error } = await client.from("admin_actions").insert(row);
  if (error) throw error;
}

/** Someone in the log. A deleted account leaves only its id. */
export interface AdminLogPerson {
  id: string;
  name: string | null;
  deleted: boolean;
}

export interface AdminLogEntry {
  id: number;
  createdAt: string;
  action: string;
  result: string;
  target: string | null;
  actor: AdminLogPerson;
  subject: AdminLogPerson | null;
}

/** One page of the admin log, newest first. `subjectUserId` keeps the rows about one user. */
export async function listAdminActions(
  client: DBClient,
  filters: { subjectUserId?: string },
  page: number,
  pageSize: number,
): Promise<{ rows: AdminLogEntry[]; total: number }> {
  let query = client.from("admin_actions").select("*", { count: "exact" });
  if (filters.subjectUserId) query = query.eq("subject_user_id", filters.subjectUserId);
  const from = (page - 1) * pageSize;
  const { data, count, error } = await query.order("id", { ascending: false }).range(from, from + pageSize - 1);
  // Past the last page: PostgREST refuses the range.
  if (error?.code === "PGRST103") return { rows: [], total: count ?? 0 };
  if (error) throw error;

  // The ids have no foreign key, so the names are looked up separately.
  const names = await getUserNames(
    client,
    data.flatMap((row) => [row.actor_user_id, ...(row.subject_user_id ? [row.subject_user_id] : [])]),
  );
  const person = (id: string): AdminLogPerson => ({ id, name: names.get(id) ?? null, deleted: !names.has(id) });
  return {
    rows: data.map((row) => ({
      id: row.id,
      createdAt: row.created_at,
      action: row.action,
      result: row.result,
      target: row.target,
      actor: person(row.actor_user_id),
      subject: row.subject_user_id ? person(row.subject_user_id) : null,
    })),
    total: count ?? 0,
  };
}
