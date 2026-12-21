"use server";

import { isHttpClientError } from "@repo/sentry/safe-error";
import { TwitchApi } from "@repo/twitch-api";
import { getTwitchLinkByUserId } from "@repo/supabase/queries/users/user";
import { toActionError } from "@/lib/action-error";
import { tryAuthContext } from "@/lib/auth";
import { newWorkflowRewardSchema } from "@/schemas/workflows";

const MANAGE_SCOPE = "channel:manage:redemptions";
const NEEDS_CONNECT = { reward: null, error: "Twitch needs your OK before StreamWizard can make rewards.", needsScope: true };

/**
 * Makes a channel point reward owned by StreamWizard, so the streamer's
 * workflows may turn it on and off, reprice it, and complete or refund its
 * redemptions (Twitch only allows that for rewards the app made).
 */
export async function createWorkflowReward(
  input: unknown,
): Promise<{ reward: { id: string; title: string } | null; error: string | null; needsScope?: boolean }> {
  const ctx = await tryAuthContext();
  if (!ctx) return { reward: null, error: "Your session ran out. Refresh the page and sign in again." };
  const parsed = newWorkflowRewardSchema.safeParse(input);
  if (!parsed.success) return { reward: null, error: parsed.error.issues[0]?.message ?? "Check the reward's settings." };

  try {
    const link = await getTwitchLinkByUserId(ctx.supabase, ctx.user.id);
    if (!link?.twitch_scopes?.includes(MANAGE_SCOPE)) {
      return NEEDS_CONNECT;
    }
    const reward = await new TwitchApi(ctx.broadcasterId).channels.createCustomReward({
      title: parsed.data.title,
      cost: parsed.data.cost,
      ...(parsed.data.prompt ? { prompt: parsed.data.prompt } : {}),
      is_user_input_required: parsed.data.inputRequired,
      background_color: parsed.data.color,
      is_enabled: true,
    });
    return { reward: { id: reward.id, title: reward.title }, error: null };
  } catch (error) {
    // 401: the Twitch login no longer works. 400: a reward with that title exists, or the channel has its 50 rewards. 403: not Affiliate or Partner.
    const status = isHttpClientError(error) ? (error as { response?: { status?: number } }).response?.status : undefined;
    if (status === 401) return NEEDS_CONNECT;
    if (status === 400) return { reward: null, error: "Twitch said no: you may already have a reward with that title, or 50 rewards." };
    if (status === 403) return { reward: null, error: "Channel point rewards need Twitch Affiliate or Partner." };
    return { reward: null, error: toActionError(error, "workflows.create_reward", "Couldn't make the reward. Try again in a minute.") };
  }
}
