import type { UserIdentity } from "@supabase/supabase-js";

/** One way to sign in to the account: a Supabase Auth identity, as the settings page shows it. */
export interface SignInMethod {
  /** The identity's own id, what the remove button sends back. */
  id: string;
  provider: string;
  label: string;
  /** The account's name at the provider. */
  name: string | null;
  addedAt: string | null;
  lastUsedAt: string | null;
  /**
   * Why it can't be removed. `channel`: the Twitch account the user's channel
   * belongs to, which the database keeps for as long as the account exists.
   * `last`: there is no other way in.
   */
  locked: "channel" | "last" | null;
}

const LABELS: Record<string, string> = { twitch: "Twitch", discord: "Discord", email: "Email" };

const NAME_FIELDS = ["full_name", "name", "nickname", "user_name", "email"];

function identityName(data: UserIdentity["identity_data"]): string | null {
  const field = NAME_FIELDS.find((key) => typeof data?.[key] === "string" && data[key].trim());
  return field ? (data![field] as string).trim() : null;
}

/**
 * `identity.id` is the account's id at the provider, `identity_id` the id of
 * the row itself. `broadcasterId` is null without a Twitch link. A Discord
 * whose link isn't finished doesn't sign in, so it is left out.
 */
export function toSignInMethods(allIdentities: UserIdentity[], broadcasterId: string | null): SignInMethod[] {
  const identities = allIdentities.filter((identity) => identity.identity_data?.link_finished !== false);
  return identities.map((identity) => ({
    id: identity.identity_id,
    provider: identity.provider,
    label: LABELS[identity.provider] ?? identity.provider,
    name: identityName(identity.identity_data),
    addedAt: identity.created_at ?? null,
    lastUsedAt: identity.last_sign_in_at ?? null,
    locked:
      identity.provider === "twitch" && identity.id === broadcasterId ? "channel" : identities.length === 1 ? "last" : null,
  }));
}
