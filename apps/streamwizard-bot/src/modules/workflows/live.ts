import { supabase } from "@repo/supabase";
import { STREAMWIZARD_BOT_USER_ID } from "@repo/twitch-api";
import { createLiveWorkflowIntake } from "@repo/workflow-intake/live";
import { resolveUserId } from "../../functions/resolveUserId";
import { env } from "../../lib/env";

/** The bot's workflow intake: on when REDIS_URL is set (@repo/workflow-intake). */
export const workflowIntake = createLiveWorkflowIntake({ redisUrl: env.REDIS_URL, client: supabase, resolveUserId, botUserId: STREAMWIZARD_BOT_USER_ID, source: "bot" });
