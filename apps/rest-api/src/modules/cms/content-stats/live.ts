import { supabase } from "@repo/supabase";
import { listCmsPublishedIds, upsertCmsContentStats } from "@repo/supabase/queries/cms/stats";
import { env } from "@/env";
import { createContentStatsApi, postHogReadConfig } from "@/modules/cms/content-stats/client";
import { createContentStatsJob } from "@/modules/cms/content-stats/job";

const config = postHogReadConfig(env);

/** Null (off) unless POSTHOG_PROJECT_ID and POSTHOG_READ_API_KEY are set. */
export const contentStats = config
  ? createContentStatsJob({
      listPosts: async () => {
        const { data, error } = await listCmsPublishedIds(supabase);
        if (error) throw error;
        return data;
      },
      api: createContentStatsApi(config),
      save: async (rows) => {
        const { error } = await upsertCmsContentStats(supabase, rows);
        if (error) throw error;
      },
    })
  : null;
