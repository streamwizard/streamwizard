import { createDiscordForumPost, type DiscordChannel, DiscordChannelType, DiscordErrorCode, forumNeedsTag } from "@repo/discord-api";
import { reportError } from "@repo/sentry";
import { discordCreateForumPost } from "@repo/workflows/catalog/discord-messages";
import { StepError } from "../types";
import { defineDiscordHandler } from "./failures";
import { buildMessage, discordText } from "./message";
import { sendAtMostOnce } from "./once";
import { pingFor } from "./pings";
import { ownChannel } from "./servers";
import { AUDIT_LOG_REASON } from "./services";

/** Discord's longest title. */
const TITLE_MAX = 100;

const NEEDS_TAG = "Every post in that forum needs a tag. Pick one in this step.";

function assertForum({ type }: DiscordChannel): void {
  if (type === DiscordChannelType.GuildMedia) {
    throw new StepError("That's a media channel, where every post needs a picture or video file. Pick a forum channel in this step.", false);
  }
  if (type !== DiscordChannelType.GuildForum) {
    throw new StepError('That channel isn\'t a forum. Pick a forum in this step, or use "Send a Discord message" for that channel.', false);
  }
}

/** The picked tags this forum still has. One that was deleted is left out, unless the forum asks for a tag and none is left. */
function tagsFor(forum: DiscordChannel, picked: string[]): { tags: string[]; gone: number } {
  const tags = picked.filter((id) => forum.available_tags?.some((tag) => tag.id === id));
  const gone = picked.length - tags.length;
  if (tags.length === 0 && forumNeedsTag(forum)) {
    throw new StepError(gone > 0 ? "The tag you picked was deleted, and every post in that forum needs one. Pick another one in this step." : NEEDS_TAG, false);
  }
  return { tags, gone };
}

export const createForumPostHandler = defineDiscordHandler(
  discordCreateForumPost,
  {
    what: "making the forum post",
    needs: "View Channel, Send Messages (Create Posts) and Embed Links in that forum, and Manage Threads (Manage Posts) for a tag that only moderators can use",
    check: "Check its title, embed, pictures and buttons.",
    refusals: { [DiscordErrorCode.ForumPostNeedsTag]: NEEDS_TAG },
  },
  async ({ config, scope, ctx, services, discord }) => {
    const title = discordText(config.title, scope, TITLE_MAX, ctx.test);
    if (title === "" || title === "[test]") return { skip: "The post's title was empty." };
    const { server, channel: forum } = await ownChannel(discord, ctx.userId, config.channelId);
    assertForum(forum);
    const { tags, gone } = tagsFor(forum, config.tagIds);
    // A test pings nobody.
    const ping = await pingFor(ctx.test ? "" : config.ping, scope, { server, channelId: forum.id, botId: discord.botId });
    const message = buildMessage(config, scope, { test: ctx.test, line: ping.line });
    if (!message) return { skip: "There was nothing to post." };

    // Discord takes no nonce here, so a second try could make a second post.
    const post = await sendAtMostOnce({ ctx, services }, () =>
      createDiscordForumPost(forum.id, { name: title, message: { ...message, allowed_mentions: ping.allowed }, applied_tags: tags, reason: AUDIT_LOG_REASON }),
    );
    const notes = [
      ping.leftOut && `without the ping: ${ping.leftOut}`,
      gone > 0 && (gone === 1 ? "without a tag that was deleted" : `without ${gone} tags that were deleted`),
    ];
    try {
      // The post has the id of its first message, and is the channel that message is in.
      await discord.recordMessage({ guildId: server.id, channelId: post.id, messageId: post.message.id, workflowId: ctx.workflowId, userId: ctx.userId });
    } catch (error) {
      // The post is there, so failing the step would say it isn't.
      reportError(error, "steps.record_forum_post", { runId: ctx.runId, seq: ctx.seq });
      notes.push("but this workflow can't edit or delete it later: saving that failed on our side");
    }
    return {
      ok: true,
      message: [`Posted in the forum ${forum.name}`, ...notes.filter(Boolean)].join(", "),
      outputs: { messageId: post.message.id, threadId: post.id, url: `https://discord.com/channels/${server.id}/${post.id}` },
    };
  },
);
