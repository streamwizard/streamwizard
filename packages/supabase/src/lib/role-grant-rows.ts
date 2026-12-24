import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../types/supabase";

type Grants = Database["public"]["Tables"]["discord_role_grants"];

/** The role is on, or on its way. */
export const OPEN_GRANT_STATES = ["waiting", "give", "active"];
/** Everything that isn't finished yet. */
export const UNFINISHED_GRANT_STATES = [...OPEN_GRANT_STATES, "take"];

/** Each new try means somebody else changed the row in between, which happens once at most in practice. */
export const MAX_CHANGE_ATTEMPTS = 5;

/**
 * Changes one role grant while it is in one of `states`, based on what is in
 * the row right now: when somebody else changed it since `seen` was read, it is
 * read again. A viewer can redeem a reward again, or unlink, while their role
 * is being given. Answers the row as changed, or null when it left `states`.
 */
export async function changeRoleGrant(
  client: SupabaseClient<Database>,
  seen: Grants["Row"],
  states: string[],
  change: (grant: Grants["Row"]) => Grants["Update"],
): Promise<Grants["Row"] | null> {
  let grant: Grants["Row"] | null = seen;
  for (let attempt = 0; attempt < MAX_CHANGE_ATTEMPTS; attempt++) {
    if (!grant || !states.includes(grant.state)) return null;
    const changed = await client
      .from("discord_role_grants")
      .update(change(grant))
      .eq("id", grant.id)
      .eq("updated_at", grant.updated_at)
      .select()
      .maybeSingle();
    if (changed.error) throw changed.error;
    if (changed.data) return changed.data;

    const current = await client.from("discord_role_grants").select("*").eq("id", seen.id).maybeSingle();
    if (current.error) throw current.error;
    grant = current.data;
  }
  throw new Error("A role grant kept changing");
}
