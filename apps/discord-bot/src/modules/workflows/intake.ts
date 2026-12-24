import { supabase } from "@repo/supabase";
import { createLiveWorkflowIntake } from "@repo/workflow-intake/live";
import { env } from "@/lib/env";

/** Where events go to start workflows: the engine's queue. Null without REDIS_URL, and then the bot has no workflows. */
export const workflowIntake = createLiveWorkflowIntake({ redisUrl: env.REDIS_URL, client: supabase, source: "discord-bot" });
