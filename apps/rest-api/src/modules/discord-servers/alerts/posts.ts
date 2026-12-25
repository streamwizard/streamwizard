import { supabase } from "@repo/supabase";
import {
  claimAlertPosts,
  failAlertPost,
  getAlertTarget,
  giveBackAlertPost,
  type DiscordAlertPost,
  type DiscordAlertTarget,
} from "@repo/supabase/queries/discord/servers/alerts";
import { isServerActive } from "@repo/supabase/queries/discord/servers/servers";
import { getServerSettings } from "@repo/supabase/queries/discord/servers/settings";
import { finishPost } from "@/modules/discord-servers/alerts/finish";
import { claimed, findAlert, sendAlert } from "@/modules/discord-servers/alerts/message";
import { fromRow } from "@/modules/discord-servers/alerts/stream";
import { eachClaimed } from "@/modules/discord-servers/each-apart";
import { reportNotSent } from "@/modules/discord-servers/posting";

/** The target of a post. Null when the alert was deleted or switched off since. */
async function activeTargetOf({ started_at, target_id, guild_id }: DiscordAlertPost): Promise<DiscordAlertTarget | null> {
  if (!target_id) return null;
  const [target, settings, isActive] = await Promise.all([
    getAlertTarget(supabase, guild_id, target_id),
    getServerSettings(supabase, guild_id),
    isServerActive(supabase, guild_id),
  ]);
  if (!target?.enabled || !settings?.alerts_enabled || !isActive) return null;
  // Switched off and on again: that only counts streams from then on.
  return Date.parse(target.post_from) <= Date.parse(started_at) ? target : null;
}

/** A post that didn't get through, or whose sender stopped halfway. It never stands there twice. */
async function sendAgain(post: DiscordAlertPost): Promise<void> {
  const target = await activeTargetOf(post);
  if (target && !post.ended_at && target.channel_id === post.channel_id) {
    await sendAlert(post, target, fromRow(post, target));
    return;
  }
  // It can be in its channel all the same, and then it still has to be ended.
  if ((await findAlert(post)) !== "absent") return;
  if (target && !post.ended_at) return giveBackAlertPost(supabase, { ...post, channel_id: target.channel_id }, new Date());
  await failAlertPost(supabase, post.id);
  // The whole stream went by without a post.
  if (target) await reportNotSent(claimed(post));
}

/** Every post that has work left: send it again, or handle its end. */
export const handleAlertPosts = (signal?: AbortSignal): Promise<void> =>
  eachClaimed(
    () => claimAlertPosts(supabase),
    (post) => post.guild_id,
    { context: "discord-servers.alert-post", signal },
    (post) => (post.state === "live" ? finishPost(post) : sendAgain(post)),
  );
