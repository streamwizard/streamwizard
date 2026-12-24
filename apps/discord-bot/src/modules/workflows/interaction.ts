import type { ButtonInteraction, ChatInputCommandInteraction } from "discord.js";
import type { WorkflowServer } from "./server";

/** What every event from a command or a button has: who did it, where and when. */
export function happenedIn({ guild, broadcasterId }: WorkflowServer, interaction: ButtonInteraction<"cached"> | ChatInputCommandInteraction<"cached">) {
  const { id, user, member, channelId, channel, createdAt } = interaction;
  return {
    broadcasterId,
    server: { id: guild.id, name: guild.name },
    member: { id: user.id, name: member.displayName },
    // An old thread isn't in the bot's memory, so it has no name here.
    channel: { id: channelId ?? "", name: channel?.name ?? "" },
    interactionId: id,
    at: createdAt,
  };
}
