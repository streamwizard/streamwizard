import { z } from "zod";
import { createPostHogApi, type PostHogApiConfig } from "@/lib/posthog-api";
import type { Env } from "@/schemas/env";

/**
 * The profiles in PostHog that nobody used for 12 months: counts them, lists
 * them and deletes them, with their events and recordings.
 */

/** Section 5 of the privacy policy names the same period. */
export const RETENTION_MONTHS = 12;

/** Null while the project or the key to delete with (scopes query:read and person:write) isn't set. */
export function postHogDeleteConfig(
  env: Pick<Env, "POSTHOG_API_HOST" | "POSTHOG_PROJECT_ID" | "POSTHOG_DELETE_API_KEY">,
): PostHogApiConfig | null {
  if (!env.POSTHOG_PROJECT_ID || !env.POSTHOG_DELETE_API_KEY) return null;
  return { host: env.POSTHOG_API_HOST, projectId: env.POSTHOG_PROJECT_ID, apiKey: env.POSTHOG_DELETE_API_KEY };
}

const PERIOD_START = `now() - INTERVAL ${RETENTION_MONTHS} MONTH`;

/** Things that happen to an account, without anybody using it: our own events, and PostHog's about the emails it sends. */
const NOT_USE = "event IN ('plan_changed', 'account_deleted') OR startsWith(event, '$workflows_')";

/**
 * Made before the period and not used in it. Starts from the profiles, not
 * from old events, so a profile whose events PostHog already dropped is found too.
 */
const UNUSED = `created_at < ${PERIOD_START}
    AND id NOT IN (SELECT person_id FROM events WHERE timestamp >= ${PERIOD_START} AND NOT (${NOT_USE}))`;

export const COUNT_ALL_QUERY = "SELECT count() FROM persons";
export const COUNT_UNUSED_QUERY = `SELECT count() FROM persons WHERE ${UNUSED}`;

/** One row per profile, with every id it is known under. */
export const listUnusedQuery = (limit: number) =>
  `
SELECT person_id, groupArray(distinct_id)
FROM person_distinct_ids
WHERE person_id IN (
  SELECT id FROM persons WHERE ${UNUSED}
)
GROUP BY person_id
ORDER BY person_id
LIMIT ${limit}`.trim();

const countRow = z.tuple([z.number().int().nonnegative()]);
const profileRow = z.tuple([z.string(), z.array(z.string()).nonempty()]);
const deletedSchema = z.object({ persons_found: z.number().int().nonnegative() });

export interface UnusedProfilesApi {
  /** How many profiles there are, and how many of those weren't used for 12 months. */
  count(): Promise<{ profiles: number; unused: number }>;
  /** The ids of each unused profile, at most `limit` profiles. */
  list(limit: number): Promise<string[][]>;
  /** One id per profile. Resolves to how many PostHog found; it deletes in the background. */
  delete(ids: string[]): Promise<number>;
}

export function createUnusedProfilesApi(config: PostHogApiConfig, fetchFn: typeof fetch = fetch): UnusedProfilesApi {
  const { post, query } = createPostHogApi(config, fetchFn);

  async function countOf(name: string, hogql: string): Promise<number> {
    const [row] = await query(name, hogql, countRow);
    if (!row) throw new Error(`PostHog answered ${name} without a number`);
    return row[0];
  }

  return {
    count: async () => ({
      profiles: await countOf("analytics_retention_profiles", COUNT_ALL_QUERY),
      unused: await countOf("analytics_retention_unused", COUNT_UNUSED_QUERY),
    }),
    list: async (limit) => (await query("analytics_retention_list", listUnusedQuery(limit), profileRow)).map(([, ids]) => ids),
    delete: async (ids) => {
      const answer = await post("persons/bulk_delete/", { distinct_ids: ids, delete_events: true, delete_recordings: true });
      return deletedSchema.parse(answer).persons_found;
    },
  };
}
