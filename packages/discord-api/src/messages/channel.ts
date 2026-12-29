import { DiscordErrorCode, DiscordNotFoundError, DiscordRateLimitError, DiscordRefusedError } from "../errors";
import { discordRequest, nullOn } from "../lib/request";
import { route } from "../lib/route";
import type { DiscordMessageBody, DiscordMessagePayload } from "./payload";

/**
 * Posts a message to a Discord channel or thread via the bot's REST API — no
 * gateway connection needed, just the bot token. Throws on failure (missing
 * channel, missing Send Messages permission, …); callers that want this to be
 * best-effort should catch it. A 429 throws DiscordRateLimitError so callers
 * can honor retry_after. After a DiscordUnavailableError the message may be
 * there all the same: only send it again with a nonce. Resolves with the new
 * message's id.
 */
export async function sendDiscordChannelMessage(channelId: string, payload: DiscordMessagePayload): Promise<{ id: string }> {
  const message = await discordRequest<{ id: string }>(route`/channels/${channelId}/messages`, {
    method: "POST",
    body: payload,
    failed: `Couldn't send message in channel ${channelId}`,
  });
  return { id: message.id };
}

/**
 * Edits a message the bot posted earlier. Same rules as sending, plus a
 * DiscordUnknownMessageError when the message was deleted in the meantime,
 * so callers can treat that as "nothing to update" instead of a failure.
 * An edit never pings anyone, whatever the content or the payload says.
 */
export async function editDiscordChannelMessage(channelId: string, messageId: string, payload: DiscordMessageBody): Promise<{ id: string }> {
  const message = await discordRequest<{ id: string }>(route`/channels/${channelId}/messages/${messageId}`, {
    method: "PATCH",
    body: { ...payload, allowed_mentions: { parse: [] } },
    failed: `Couldn't edit message ${messageId} in channel ${channelId}`,
  });
  return { id: message.id };
}

/** Deletes a message. One that is already gone counts as done. The bot's own need no permission, others Manage Messages. */
export async function deleteDiscordChannelMessage(channelId: string, messageId: string, reason?: string): Promise<void> {
  await discordRequest<void>(route`/channels/${channelId}/messages/${messageId}`, {
    method: "DELETE",
    reason,
    failed: `Couldn't delete message ${messageId} in channel ${channelId}`,
  }).catch(nullOn(DiscordErrorCode.UnknownMessage));
}

/** What Discord says no with when there is nobody to send it to, or no message any more. */
const CANT_PUBLISH: readonly number[] = [DiscordErrorCode.WrongChannelType, DiscordErrorCode.UnknownMessage];

/**
 * Publishes a message the bot posted in an announcement channel: the servers
 * that follow the channel get it too. One that was published before counts as
 * done, so this is safe to repeat. False when Discord doesn't do it: about 10
 * an hour go through per channel, and only in an announcement channel. The
 * message is in its own channel either way, so nobody has to try again.
 */
export async function publishToFollowers(channelId: string, messageId: string): Promise<boolean> {
  try {
    await discordRequest<unknown>(route`/channels/${channelId}/messages/${messageId}/crosspost`, {
      method: "POST",
      failed: `Couldn't publish message ${messageId} in channel ${channelId}`,
    });
    return true;
  } catch (error) {
    if (error instanceof DiscordRateLimitError) return false;
    if (!(error instanceof DiscordRefusedError || error instanceof DiscordNotFoundError)) throw error;
    if (error.code === DiscordErrorCode.AlreadyPublished) return true;
    if (CANT_PUBLISH.includes(error.code)) return false;
    throw error;
  }
}

/** Pins a message in its channel. One that is pinned already counts as done, so this is safe to repeat. */
export async function pinDiscordMessage(channelId: string, messageId: string, reason?: string): Promise<void> {
  await discordRequest<void>(route`/channels/${channelId}/messages/pins/${messageId}`, {
    method: "PUT",
    reason,
    failed: `Couldn't pin message ${messageId} in channel ${channelId}`,
  });
}

/**
 * Ends a poll the bot posted before its time is up. One that was over already
 * counts as done, so this is safe to repeat.
 */
export async function endDiscordPoll(channelId: string, messageId: string): Promise<void> {
  try {
    await discordRequest<unknown>(route`/channels/${channelId}/polls/${messageId}/expire`, {
      method: "POST",
      failed: `Couldn't end poll ${messageId} in channel ${channelId}`,
    });
  } catch (error) {
    if (!(error instanceof DiscordRefusedError && error.code === DiscordErrorCode.PollExpired)) throw error;
  }
}
