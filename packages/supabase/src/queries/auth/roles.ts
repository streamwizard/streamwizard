import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types/supabase";

type DBClient = SupabaseClient<Database>;

/** Platform roles (`user_roles`). Every admin check and role change goes through here. */

export const ADMIN_ROLE = "admin";

export async function isUserAdmin(client: DBClient, userId: string): Promise<boolean> {
  const { data } = await client
    .from("user_roles")
    .select("id")
    .eq("user_id", userId)
    .eq("role", ADMIN_ROLE)
    .maybeSingle();
  return !!data;
}

/** The user ids of every admin. */
export async function listAdminIds(client: DBClient): Promise<string[]> {
  const { data, error } = await client.from("user_roles").select("user_id").eq("role", ADMIN_ROLE);
  if (error) throw error;
  return data.map((row) => row.user_id);
}

/** The id of the user's admin role row, or null when they aren't an admin. Throws on a read error. */
export async function getAdminRoleId(client: DBClient, userId: string): Promise<string | null> {
  const { data, error } = await client
    .from("user_roles")
    .select("id")
    .eq("user_id", userId)
    .eq("role", ADMIN_ROLE)
    .maybeSingle();
  if (error) throw error;
  return data?.id ?? null;
}

/**
 * Gives the user the admin role and returns the new row's id. `actorUserId` is
 * the admin doing it: the database refuses anyone else and names them in the
 * role change event. Needs a service-role client.
 */
export async function grantAdminRole(client: DBClient, userId: string, actorUserId: string): Promise<string> {
  const { data, error } = await client.rpc("grant_user_role", {
    p_user_id: userId,
    p_role: ADMIN_ROLE,
    p_actor: actorUserId,
  });
  if (error) throw error;
  return data;
}

/**
 * The admin role for an account when no admin is acting: setting up the first
 * admin, and the browser tests. The role change is logged without an actor.
 */
export async function grantAdminRoleWithoutActor(client: DBClient, userId: string): Promise<string> {
  const { data, error } = await client
    .from("user_roles")
    .insert({ user_id: userId, role: ADMIN_ROLE })
    .select("id")
    .single();
  if (error) throw error;
  return data.id;
}

/** Removes one role row, logged under `actorUserId` like a grant. Needs a service-role client. */
export async function deleteUserRole(client: DBClient, roleId: string, actorUserId: string): Promise<void> {
  const { error } = await client.rpc("revoke_user_role", { p_role_id: roleId, p_actor: actorUserId });
  if (error) throw error;
}
