import type { ButtonInteraction, ChatInputCommandInteraction } from "discord.js";
import { atMost } from "@/lib/at-most";
import { tell } from "@/modules/interactions/answers";
import { knownMember } from "./member-facts";
import type { WorkflowServer } from "./server";

type WorkflowInteraction = ButtonInteraction<"cached"> | ChatInputCommandInteraction<"cached">;

/** What every event from a command or a button has: who did it, where and when. */
export function happenedIn({ guild, broadcasterId }: WorkflowServer, interaction: WorkflowInteraction) {
  const { id, member, channelId, channel, createdAt } = interaction;
  return {
    broadcasterId,
    server: { id: guild.id, name: guild.name },
    member: knownMember(member),
    // An old thread isn't in the bot's memory, so it has no name here.
    channel: { id: channelId ?? "", name: channel?.name ?? "" },
    interactionId: id,
    at: createdAt,
  };
}

// The first answer to somebody is free. A second message counts for the 50
// requests a second of the whole bot, so a crowd's wait in line here and what
// the bot does elsewhere gets through.
const fiveAtOnce = atMost(5);

/** One more line, after the first answer. */
export const tellMore = (interaction: WorkflowInteraction, content: string): Promise<void> => fiveAtOnce(() => tell(interaction, content));
