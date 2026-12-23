import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types/supabase";
import { encryptToken, decryptToken } from "../../crypto";
import { supabase } from "../../index";

type DBClient = SupabaseClient<Database>;

/** The parts of a Twitch token grant we store. A Twitch refresh response fits it
 *  as is; the response type itself belongs to @repo/twitch-api, which depends on
 *  this package, so it can't be imported here. */
export interface TwitchTokenGrant {
  access_token: string;
  refresh_token: string;
  expires_in: number;
  scope?: string[];
}

/** True when a channel's token couldn't be read because nobody linked that channel (or its tokens are gone). */
export function isNoTwitchLink(error: unknown): boolean {
  const { code, message } = (error ?? {}) as { code?: unknown; message?: unknown };
  // PGRST116 is .single() finding no row.
  return code === "PGRST116" || (typeof message === "string" && /^No (access token|refresh token|Twitch integration) found for channel$/.test(message));
}

// get twitch integration by channel id
export async function getChannelAccessToken(channelId: string): Promise<string> {
  const { data, error } = await supabase.from("integrations_twitch").select("access_token_ciphertext, access_token_iv, access_token_tag").eq("twitch_user_id", channelId).single();

  if (error) {
    throw error;
  }

  if (!data.access_token_ciphertext || !data.access_token_iv || !data.access_token_tag) {
    throw new Error("No access token found for channel");
  }

  // Decrypt the token before returning
  return decryptToken(data.access_token_ciphertext, data.access_token_iv, data.access_token_tag);
}

/** A channel's stored tokens as one token refresh reads them. */
export interface StoredChannelTokens {
  /** Null when the row has no access token. */
  accessToken: string | null;
  refreshToken: string;
  /** The stored ciphertext of the refresh token. Every write encrypts with a
   *  new IV, so it names this one stored value: `replaceChannelTokens` only
   *  writes while the row still holds it. */
  refreshTokenCiphertext: string;
}

const CHANNEL_TOKEN_COLUMNS =
  "access_token_ciphertext, access_token_iv, access_token_tag, refresh_token_ciphertext, refresh_token_iv, refresh_token_tag" as const;

/** The channel's stored tokens, decrypted. Throws when the channel has no row or no refresh token. */
export async function getStoredChannelTokens(client: DBClient, channelId: string): Promise<StoredChannelTokens> {
  const { data, error } = await client
    .from("integrations_twitch")
    .select(CHANNEL_TOKEN_COLUMNS)
    .eq("twitch_user_id", channelId)
    .maybeSingle();

  if (error) {
    throw error;
  }
  if (!data) {
    throw new Error("No Twitch integration found for channel");
  }
  if (!data.refresh_token_ciphertext || !data.refresh_token_iv || !data.refresh_token_tag) {
    throw new Error("No refresh token found for channel");
  }

  return {
    accessToken:
      data.access_token_ciphertext && data.access_token_iv && data.access_token_tag
        ? decryptToken(data.access_token_ciphertext, data.access_token_iv, data.access_token_tag)
        : null,
    refreshToken: decryptToken(data.refresh_token_ciphertext, data.refresh_token_iv, data.refresh_token_tag),
    refreshTokenCiphertext: data.refresh_token_ciphertext,
  };
}

/**
 * Stores a refreshed grant, only if the row still holds the refresh token
 * value it was read with (`previousRefreshTokenCiphertext`), so a grant that
 * another process stored in the meantime is never overwritten. Returns
 * whether the row was written.
 */
export async function replaceChannelTokens(
  client: DBClient,
  channelId: string,
  previousRefreshTokenCiphertext: string,
  newToken: TwitchTokenGrant,
): Promise<boolean> {
  // Encrypt both access and refresh tokens
  const encryptedAccessToken = encryptToken(newToken.access_token);
  const encryptedRefreshToken = encryptToken(newToken.refresh_token);

  const { data, error } = await client
    .from("integrations_twitch")
    .update({
      access_token_ciphertext: encryptedAccessToken.ciphertext,
      access_token_iv: encryptedAccessToken.iv,
      access_token_tag: encryptedAccessToken.authTag,
      refresh_token_ciphertext: encryptedRefreshToken.ciphertext,
      refresh_token_iv: encryptedRefreshToken.iv,
      refresh_token_tag: encryptedRefreshToken.authTag,
      token_expires_at: new Date(Date.now() + newToken.expires_in * 1000).toISOString(),
      // The refresh response names the scopes on the new grant, so every
      // refresh is a free scope sync (see twitch_scopes on the table).
      ...(Array.isArray(newToken.scope)
        ? { twitch_scopes: newToken.scope, scopes_synced_at: new Date().toISOString() }
        : {}),
      updated_at: new Date().toISOString(),
    })
    .eq("twitch_user_id", channelId)
    .eq("refresh_token_ciphertext", previousRefreshTokenCiphertext)
    .select("id");

  if (error) {
    throw error;
  }
  return (data ?? []).length > 0;
}

/** Whether the row holds the same grant as when `used` was read. Re-encrypting
 *  for a key rotation changes the ciphertexts, never the tokens. */
function holdsSameGrant(current: StoredChannelTokens, used: StoredChannelTokens): boolean {
  return current.refreshToken === used.refreshToken && current.accessToken === used.accessToken;
}

/**
 * The access token of a newer grant: the one in the row when it no longer
 * holds the tokens `used` was read with, because another process refreshed
 * (or the user signed in again) since. Null while the row still holds them.
 */
export async function getNewerChannelAccessToken(
  client: DBClient,
  channelId: string,
  used: StoredChannelTokens,
): Promise<string | null> {
  const current = await getStoredChannelTokens(client, channelId);
  return holdsSameGrant(current, used) ? null : current.accessToken;
}

/** How often a refreshed grant is offered to a row that is re-encrypted under it. */
const STORE_ATTEMPTS = 3;

/**
 * Stores the grant a refresh got for the refresh token in `used`, and returns
 * the access token to go on with. Several processes can refresh the same
 * channel at once; the row takes the first grant and the others adopt it:
 *
 * - the row still holds what `used` was read from: `grant` is stored and its
 *   access token returned;
 * - the row holds other tokens by now: a newer grant is in use, so `grant`
 *   is dropped and the stored access token returned;
 * - the row holds the same tokens under new ciphertexts (re-encrypted for a
 *   key rotation): `grant` is stored over those.
 */
export async function storeRefreshedChannelTokens(
  client: DBClient,
  channelId: string,
  used: StoredChannelTokens,
  grant: TwitchTokenGrant,
): Promise<string> {
  let previousCiphertext = used.refreshTokenCiphertext;
  for (let attempt = 0; attempt < STORE_ATTEMPTS; attempt++) {
    if (await replaceChannelTokens(client, channelId, previousCiphertext, grant)) return grant.access_token;

    const current = await getStoredChannelTokens(client, channelId);
    if (!holdsSameGrant(current, used)) {
      if (!current.accessToken) throw new Error("No access token found for channel");
      return current.accessToken;
    }
    previousCiphertext = current.refreshTokenCiphertext;
  }
  throw new Error("Could not store the refreshed Twitch tokens: the row kept changing");
}

// fetch the twitch app token from supabase
export async function getTwitchAppToken(): Promise<{ access_token: string; expires_in: number; updated_at: string }> {
  const { data, error } = await supabase.from("twitch_app_token").select("access_token_ciphertext, access_token_iv, access_token_tag, expires_in, updated_at").single();

  if (error) {
    throw error;
  }

  if (!data.access_token_ciphertext || !data.access_token_iv || !data.access_token_tag || !data.expires_in || !data.updated_at) {
    throw new Error("No app token found or missing encrypted data");
  }

  // Decrypt the token before returning
  const decryptedToken = decryptToken(data.access_token_ciphertext, data.access_token_iv, data.access_token_tag);

  return {
    access_token: decryptedToken,
    expires_in: data.expires_in,
    updated_at: data.updated_at,
  };
}

// update twitch app token in supabase
export async function updateTwitchAppToken(accessToken: string, expiresIn: number): Promise<void> {
  const encryptedToken = encryptToken(accessToken);

  const { error } = await supabase
    .from("twitch_app_token")
    .upsert(
      {
        singleton: "singleton",
        access_token_ciphertext: encryptedToken.ciphertext,
        access_token_iv: encryptedToken.iv,
        access_token_tag: encryptedToken.authTag,
        expires_in: expiresIn,
      },
      { onConflict: "singleton" }
    );

  if (error) {
    throw error;
  }
}
