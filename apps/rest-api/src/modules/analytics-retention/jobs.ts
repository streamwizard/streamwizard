import { supabase } from "@repo/supabase";
import { getAccountLastActivity } from "@repo/supabase/queries/users/inactive-accounts";
import { env } from "@/env";
import { createIntervalJob } from "@/lib/interval-job";
import type { PostHogApiConfig } from "@/lib/posthog-api";
import { createUnusedProfilesApi, postHogDeleteConfig } from "@/modules/analytics-retention/client";
import { createAnalyticsPurge } from "@/modules/analytics-retention/purge";

const RUN_INTERVAL_MS = 24 * 60 * 60 * 1000;
const FIRST_RUN_DELAY_MS = 10 * 60 * 1000;

function createLiveJob(config: PostHogApiConfig) {
  return createIntervalJob({
    name: "analytics-retention",
    firstDelayMs: FIRST_RUN_DELAY_MS,
    intervalMs: RUN_INTERVAL_MS,
    pass: createAnalyticsPurge({
      posthog: createUnusedProfilesApi(config),
      lastActivity: (userId) => getAccountLastActivity(supabase, userId),
    }),
    onDone: ({ deleted, kept }) => {
      if (deleted || kept) console.log(`[analytics-retention] deleted ${deleted}, kept ${kept} our database still sees`);
    },
    errorContext: "analytics-retention.run",
  });
}

const config = postHogDeleteConfig(env);

/** Null (off) unless POSTHOG_PROJECT_ID and POSTHOG_DELETE_API_KEY are set. */
export const analyticsRetention = config ? createLiveJob(config) : null;
