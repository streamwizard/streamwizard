import { withKnownType } from "@repo/cms";
import { reportError } from "@repo/sentry";
import { supabase } from "@repo/supabase";
import {
  listCmsOldPosts,
  listCmsPublishedIds,
  reportCmsOldPosts,
  upsertCmsContentStats,
} from "@repo/supabase/queries/cms/stats";
import { env } from "@/env";
import { createContentStatsApi, postHogReadConfig } from "@/modules/cms/content-stats/client";
import { createContentStatsJob } from "@/modules/cms/content-stats/job";
import { reportOldPosts, type OldPostsDeps } from "@/modules/cms/old-posts";

const oldPosts: OldPostsDeps = {
  find: async (updatedBefore) => {
    const { data, error } = await listCmsOldPosts(supabase, updatedBefore);
    if (error) throw error;
    const posts = data.map(({ id, live, stats }) => ({
      id,
      type: live.type,
      slug: live.slug,
      title: live.title,
      updatedAt: live.content_updated_at,
      views: stats.views,
    }));
    return withKnownType(posts, (unknown) => reportError(unknown, "cms-old-posts"));
  },
  send: async (payload) => {
    const { data, error } = await reportCmsOldPosts(supabase, payload);
    if (error) throw error;
    return data;
  },
  siteUrl: env.NEXT_PUBLIC_BASE_URL,
};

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
      afterCount: async () => {
        const told = await reportOldPosts(oldPosts);
        if (told > 0) console.log(`[cms-old-posts] told the log channel about ${told} posts`);
      },
    })
  : null;
