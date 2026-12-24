import type { SupabaseClient } from "@supabase/supabase-js";
import { EXPORT_TABLES, type ExportSpec, type OwnerKind, SECRETS_NOT_EXPORTED } from "./data-export-tables";

/**
 * "Download my data" export. Every table a user owns rows in, paged out in full
 * (the list is in data-export-tables.ts), plus their sign-in details.
 *
 * Takes a service-role client: several tables (ingest, Cloud OBS, roles,
 * Discord activity) give users no read access through RLS, and an RLS client
 * would silently return nothing for them. Every query filters on the ids the
 * caller passes, which must come from the authenticated session.
 *
 * Typed against a loose client on purpose: this walks ~50 tables generically,
 * and threading the generated Database union through a dynamic table name buys
 * nothing here — the rows go straight into a JSON blob.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyClient = SupabaseClient<any, any, any>;

const PAGE_SIZE = 500;

/**
 * Throws on a failed page instead of breaking out: silently stopping used to
 * hand the user a truncated export presented as complete. Callers report the
 * throw and surface it as a retryable error.
 */
async function fetchAllPages(
  client: AnyClient,
  spec: ExportSpec,
  ownerValue: string,
): Promise<unknown[]> {
  const pageSize = spec.pageSize ?? PAGE_SIZE;
  const rows: unknown[] = [];
  let from = 0;

  while (true) {
    const columns = [spec.columns ?? "*", spec.embed].filter(Boolean).join(", ");
    let query = client.from(spec.table).select(columns).eq(spec.ownerThrough ?? spec.column, ownerValue);
    for (const column of spec.orderBy ?? []) query = query.order(column);
    const { data, error } = await query.range(from, from + pageSize - 1);

    if (error) {
      throw new Error(`data export query failed for "${spec.table}" at offset ${from}`, { cause: error });
    }
    if (!data) break;
    rows.push(...(spec.prepare ? data.map(spec.prepare) : data));
    if (data.length < pageSize) break;
    from += pageSize;
  }

  return rows;
}

const SECRET_KEY = /token|secret|password/i;

/** What Twitch or Discord told Supabase Auth about the person. It keeps no tokens in here; a key that names one stays out. */
function withoutSecrets(details: Record<string, unknown> | undefined): Record<string, unknown> {
  return JSON.parse(JSON.stringify(details ?? {}, (key, value) => (SECRET_KEY.test(key) ? undefined : value)));
}

/** Sign-in details from Supabase Auth, without tokens or factors' secrets. */
async function fetchSignInDetails(client: AnyClient, userId: string): Promise<Record<string, unknown> | null> {
  const { data, error } = await client.auth.admin.getUserById(userId);
  if (error) throw new Error("data export: sign-in details lookup failed", { cause: error });
  const user = data.user;
  if (!user) return null;
  return {
    email: user.email ?? null,
    created_at: user.created_at,
    last_sign_in_at: user.last_sign_in_at ?? null,
    last_sign_in_details: withoutSecrets(user.user_metadata),
    providers: user.app_metadata?.providers ?? [],
    // A Discord whose link isn't finished isn't one of the user's yet (20270226210000).
    identities: (user.identities ?? [])
      .filter((identity) => identity.identity_data?.link_finished !== false)
      .map((identity) => ({
        provider: identity.provider,
        created_at: identity.created_at ?? null,
        last_sign_in_at: identity.last_sign_in_at ?? null,
        details: withoutSecrets(identity.identity_data),
      })),
  };
}

/** Not in the file, so the reader knows they exist and how to get them. */
const ABOUT_THIS_EXPORT = {
  secrets_not_included: SECRETS_NOT_EXPORTED,
  media_files:
    "media_library lists your uploaded files. Download the files themselves from the media library in the dashboard.",
  cloud_obs_files:
    "Your Cloud OBS scene collections and media stay inside your Cloud OBS instance. Export them from OBS while it runs.",
  analytics_and_error_reports:
    "Product analytics (PostHog) and error reports (Sentry) aren't in this file. Email support@streamwizard.org to get a copy.",
};

/**
 * Collects everything the user owns. Rejects if any table fails — a partial
 * export that looks complete is worse than none.
 */
export async function exportUserData(
  client: AnyClient,
  owner: { userId: string; broadcasterId: string },
): Promise<Record<string, unknown>> {
  // Discord community tables are keyed by the Discord id of the linked account.
  const { data: discord, error: discordError } = await client
    .from("integrations_discord")
    .select("discord_user_id")
    .eq("user_id", owner.userId)
    .maybeSingle();
  if (discordError) throw new Error("data export: discord link lookup failed", { cause: discordError });
  const discordUserId: string | null = discord?.discord_user_id ?? null;

  const ownerValues: Record<OwnerKind, string | null> = {
    user: owner.userId,
    broadcaster: owner.broadcasterId,
    discord: discordUserId,
  };
  const specs = EXPORT_TABLES.filter((spec) => ownerValues[spec.owner] !== null);

  const profilePromise = client
    .from("users")
    .select("name, email, avatar_url, created_at")
    .eq("id", owner.userId)
    .single();
  const tablesPromise = Promise.all(specs.map((spec) => fetchAllPages(client, spec, ownerValues[spec.owner]!)));

  const [profile, signIn, tables] = await Promise.all([
    profilePromise,
    fetchSignInDetails(client, owner.userId),
    tablesPromise,
  ]);

  const exportData: Record<string, unknown> = { about_this_export: ABOUT_THIS_EXPORT };
  if (profile.data) exportData.profile = profile.data;
  if (signIn) exportData.sign_in = signIn;

  specs.forEach((spec, index) => {
    const rows = tables[index] ?? [];
    if (rows.length) exportData[spec.key] = rows;
  });

  return exportData;
}
