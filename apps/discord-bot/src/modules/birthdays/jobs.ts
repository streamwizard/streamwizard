import { supabase } from "@repo/supabase";
import { claimBirthdayPosts } from "@repo/supabase/queries/discord/servers/birthdays";
import { createDuePosts, findPostingServer } from "@/modules/servers/due-posts";
import { celebrate, ROUND_MS } from "./celebrate";
import { reportBirthdayError } from "./report";

/** Per round. Most servers keep the hour we start with, so they come together. */
const CLAIMED_AT_ONCE = 50;

/** The birthday messages of streamers' servers, in their own morning. */
export const {
  sendDue: sendDueBirthdays,
  start: startBirthdays,
  stop: stopBirthdays,
} = createDuePosts({
  roundMs: ROUND_MS,
  claim: () => claimBirthdayPosts(supabase, CLAIMED_AT_ONCE),
  async send(client, post) {
    const found = await findPostingServer(client, post.guild_id);
    await celebrate(post, found && { guild: found.guild, userId: found.server.server.user_id, settings: found.server.settings });
  },
  report: reportBirthdayError,
});
