import { supabase } from "@repo/supabase";
import { claimAlertPosts, failAlertPost, getAlertTarget, type DiscordAlertPost } from "@repo/supabase/queries/discord/servers/alerts";
import { endedMessage, finishPost } from "@/modules/discord-servers/alerts/finish";
import { sendAlert, sendMessage } from "@/modules/discord-servers/alerts/message";
import { fromRow, placeOf } from "@/modules/discord-servers/alerts/stream";
import { eachApart } from "@/modules/discord-servers/each-apart";
import { postGivenUp } from "@/modules/discord-servers/posting";

const BATCH = 50;
/** Per pass, so a long list can't keep one going forever. */
const MAX_BATCHES = 20;

/** A post that didn't get through, or whose sender stopped halfway. The same row gives the same message, so it never stands there twice. */
async function sendAgain(post: DiscordAlertPost): Promise<void> {
  const target = post.target_id ? await getAlertTarget(supabase, post.guild_id, post.target_id) : null;
  if (!target?.enabled) return failAlertPost(supabase, post.id);
  if (!post.ended_at) {
    await sendAlert(post, target, fromRow(post, target));
    return;
  }
  // The stream is over already, but the first try may have got through. This
  // finds that message, and otherwise posts one that pings nobody.
  const message = await endedMessage(post);
  if (message) await sendMessage(post, message);
}

function handle(post: DiscordAlertPost): Promise<void> {
  if (post.state === "failed") return postGivenUp(placeOf(post), post.first_tried_at);
  return post.state === "live" ? finishPost(post) : sendAgain(post);
}

/** Every post that has work left: send it again, or handle its end. */
export async function handleAlertPosts(signal?: AbortSignal): Promise<void> {
  for (let batch = 0; batch < MAX_BATCHES && !signal?.aborted; batch++) {
    const posts = await claimAlertPosts(supabase, BATCH);
    await eachApart(posts, (post) => post.guild_id, { context: "discord-servers.alert-post", signal }, handle);
    if (posts.length < BATCH) return;
  }
}
