import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types/supabase";

type DBClient = SupabaseClient<Database>;

export type MarketingConsentSource = "dashboard_prompt" | "settings" | "email_unsubscribe";

export interface MarketingConsent {
  email_opt_in: boolean;
  answered_at: string;
}

/**
 * The account's answer on marketing email, or null when it was never asked.
 * RLS limits the user client to the caller's own row.
 */
export async function getMarketingConsent(client: DBClient, userId: string): Promise<MarketingConsent | null> {
  const { data, error } = await client
    .from("marketing_consents")
    .select("email_opt_in, answered_at")
    .eq("user_id", userId)
    .maybeSingle();
  if (error) throw error;
  return data;
}

/**
 * Records an answer. Service role only (the table gives users no write
 * access), after the caller authenticated the user: the time is set here, on
 * the server, never taken from the browser.
 *
 * The row holds the current answer. The database appends every answer saved
 * here to `marketing_consent_events`, so earlier answers stay on record; no
 * caller writes that table.
 */
export async function saveMarketingConsent(
  client: DBClient,
  userId: string,
  answer: { emailOptIn: boolean; source: MarketingConsentSource; wordingVersion: string },
): Promise<MarketingConsent> {
  const { data, error } = await client
    .from("marketing_consents")
    .upsert(
      {
        user_id: userId,
        email_opt_in: answer.emailOptIn,
        source: answer.source,
        wording_version: answer.wordingVersion,
        answered_at: new Date().toISOString(),
      },
      { onConflict: "user_id" },
    )
    .select("email_opt_in, answered_at")
    .single();
  if (error) throw error;
  return data;
}

/**
 * The accounts that use this email address. PostHog records an unsubscribe
 * under the address, not the account, so the unsubscribe webhook maps it back
 * here. Service role only.
 */
export async function listAccountIdsByEmail(client: DBClient, email: string): Promise<string[]> {
  // Case-insensitive exact match: ilike with its wildcards escaped.
  const pattern = email.trim().replace(/[\\%_]/g, (char) => `\\${char}`);
  const { data, error } = await client.from("users").select("id").ilike("email", pattern);
  if (error) throw error;
  return data.map((row) => row.id);
}
