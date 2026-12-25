import { DiscordAPIError, MessageFlags, RESTJSONErrorCodes, type RepliableInteraction } from "discord.js";

/** For anything the bot doesn't do in this server, whatever the reason. */
export const NOT_HERE = "This doesn't work in this server.";
export const TRY_AGAIN = "Something went wrong. Try again in a moment.";
export const TRY_LATER = "That didn't go through. Try again in a minute.";

/**
 * What came of an answer:
 *
 *   yes        they see it
 *   by_other   they saw one from the other copy of the bot: during a deploy both
 *              get everything, and Discord takes the first answer only
 *   too_late   nobody answered in time. They see that it failed
 */
export type Answered = "yes" | "by_other" | "too_late";

const NO_ANSWER: Partial<Record<number | string, Answered>> = {
  [RESTJSONErrorCodes.InteractionHasAlreadyBeenAcknowledged]: "by_other",
  [RESTJSONErrorCodes.UnknownInteraction]: "too_late",
};

/** Gives an answer, which other handlers may have been first with. Throws for every other error. */
export async function answer(give: () => Promise<unknown>): Promise<Answered> {
  try {
    await give();
    return "yes";
  } catch (error) {
    const outcome = error instanceof DiscordAPIError ? NO_ANSWER[error.code] : undefined;
    if (!outcome) throw error;
    return outcome;
  }
}

/** One line only this person sees. */
export async function tell(interaction: RepliableInteraction, content: string): Promise<void> {
  const payload = { content, flags: MessageFlags.Ephemeral } as const;
  await answer(() => (interaction.replied || interaction.deferred ? interaction.followUp(payload) : interaction.reply(payload)));
}
