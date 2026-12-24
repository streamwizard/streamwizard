import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types/supabase";

type DBClient = SupabaseClient<Database>;

/**
 * The users with exactly this name, or with this email address when it has an
 * "@" in it. A name isn't unique: at most two come back, enough to see that.
 * Throws on error.
 */
export async function findUsersByNameOrEmail(
  client: DBClient,
  nameOrEmail: string,
): Promise<{ id: string; name: string }[]> {
  const column = nameOrEmail.includes("@") ? "email" : "name";
  const { data, error } = await client.from("users").select("id, name").eq(column, nameOrEmail).limit(2);
  if (error) throw error;
  return data;
}
