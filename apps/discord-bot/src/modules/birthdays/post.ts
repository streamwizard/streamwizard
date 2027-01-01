import type { Guild } from "discord.js";
import type { BuiltMessage } from "@repo/discord-message";
import { BuiltMessageError, BuiltMessageSendError, publishBuiltMessage } from "@/lib/built-message";
import type { MessageChannel } from "@/lib/channel-checks";
import { deletePosts } from "@/modules/messages/delete-posts";
import { mediaBaseOf, serverPictures } from "@/modules/messages/message-facts";
import { namingChannel, type Named } from "@/modules/messages/naming-channel";
import { postProblem } from "@/modules/welcome/post-place";

export interface BirthdayPost {
  /** Filled in. */
  message: BuiltMessage;
  named: Named;
  /** The same post always gives the same ones, so a second try gets back what the first one posted. */
  nonceOf: (index: number) => string;
}

export type PostResult =
  | { is: "posted" }
  /** Nothing of it is in Discord. `error` says what is wrong with the message itself. */
  | { is: "refused"; problem: "channel_gone" | "missing_permission" | "message_refused"; error?: BuiltMessageError }
  /** No usable answer. It may be there. */
  | { is: "unsure"; cause: unknown; messageIds: string[] };

export async function postBirthday(channel: MessageChannel, { guild, userId }: { guild: Guild; userId: string }, { message, named, nonceOf }: BirthdayPost): Promise<PostResult> {
  try {
    await publishBuiltMessage({
      channel: namingChannel(channel, named, nonceOf),
      message,
      values: {},
      pictures: serverPictures(guild),
      allowedUploadBase: mediaBaseOf(userId),
    });
    return { is: "posted" };
  } catch (error) {
    if (error instanceof BuiltMessageError) return { is: "refused", problem: "message_refused", error };
    if (!(error instanceof BuiltMessageSendError)) throw error;
    const problem = postProblem(error.cause);
    if (!problem) return { is: "unsure", cause: error.cause, messageIds: error.messageIds };
    // Half a message is worse than none.
    await deletePosts(channel, error.messageIds);
    return { is: "refused", problem };
  }
}
