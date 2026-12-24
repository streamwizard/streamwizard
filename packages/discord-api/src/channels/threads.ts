import { DiscordChannelType } from "../guilds/types";
import { discordRequest } from "../lib/request";
import { route } from "../lib/route";
import type { DiscordMessageBody } from "../messages/payload";

export interface DiscordThread {
  id: string;
  name: string;
  type: number;
  /** The channel it is in. */
  parent_id: string;
}

interface DiscordNewThread {
  /** 1 to 100 characters. */
  name: string;
  /** Minutes without a message before it leaves the channel list. The channel's own setting when left out. */
  auto_archive_duration?: 60 | 1440 | 4320 | 10080;
  /** Shown in the server's audit log. */
  reason?: string;
}

export interface DiscordCreateThreadInput extends DiscordNewThread {
  /** Starts the thread at this message. A message has at most one: a second throws DiscordRefusedError with ThreadAlreadyExists. */
  messageId?: string;
  /** For a thread without a message: PublicThread when left out. An announcement channel takes AnnouncementThread instead. */
  type?: number;
}

/** Starts a thread in a text or announcement channel, on its own or at a message. Needs Create Public Threads. */
export async function createDiscordThread(channelId: string, { messageId, type, reason, ...thread }: DiscordCreateThreadInput): Promise<DiscordThread> {
  const path = messageId ? route`/channels/${channelId}/messages/${messageId}/threads` : route`/channels/${channelId}/threads`;
  return discordRequest(path, {
    method: "POST",
    body: messageId ? thread : { ...thread, type: type ?? DiscordChannelType.PublicThread },
    reason,
    failed: `Couldn't start a thread in channel ${channelId}`,
  });
}

export interface DiscordForumPostInput extends DiscordNewThread {
  message: DiscordMessageBody;
  /** Ids of the forum's tags, at most 5. Some forums ask for one: without it, DiscordRefusedError with ForumPostNeedsTag. */
  applied_tags?: string[];
}

export interface DiscordForumPost extends DiscordThread {
  /** The first message. Edit it with the post's own id as the channel. */
  message: { id: string };
}

/** Starts a post in a forum or media channel. Needs Send Messages. */
export async function createDiscordForumPost(channelId: string, { reason, ...post }: DiscordForumPostInput): Promise<DiscordForumPost> {
  return discordRequest(route`/channels/${channelId}/threads`, {
    method: "POST",
    body: post,
    reason,
    failed: `Couldn't start a post in forum ${channelId}`,
  });
}
