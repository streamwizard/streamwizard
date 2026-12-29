import { type ChatInputCommandInteraction, type InteractionReplyOptions, MessageFlags } from "discord.js";
import { reportError } from "@repo/sentry";
import { createReportThrottle, errorFingerprint } from "@repo/sentry/throttle";
import { COMMAND_TEXT_OPTION, DEFAULT_REPLY } from "@repo/workflows/catalog/discord-command";
import { answer, tell, TRY_LATER } from "@/modules/interactions/answers";
import { viewerLinkRow } from "@/modules/viewer-link/link-page";
import { TOO_MANY } from "@/modules/workflows/commands";
import { personMay, serverMay } from "@/modules/workflows/limits";
import { findSlashCommand } from "./lookup";
import { type DiscordCommandResult, runFor } from "./run";

// A command of the streamer, used with "/". A "!name" in a channel is for Twitch
// chat only. Nothing of what somebody types is saved.

/** Discord waits three seconds for a first answer. */
const ANSWER_WITHIN_MS = 2_000;

type Said = Pick<InteractionReplyOptions, "content" | "components">;

const CONNECT: Said = { content: "Connect your Twitch account to use this.", components: [viewerLinkRow()] };

/** What somebody gets instead of an answer. */
function refusal(result: Exclude<DiscordCommandResult, { kind: "answer" }>): Said {
  switch (result.kind) {
    case "not_linked":
      return CONNECT;
    case "not_allowed":
      return { content: "You can't use this command." };
    case "cooling_down":
      return { content: "That was just used. Try again in a moment." };
    case "not_started":
      return { content: TRY_LATER };
    case "not_now":
      return { content: result.when === "live" ? "This only works while the stream is live." : "This only works while the stream is offline." };
  }
}

// Twitch or the database being away goes wrong for every command at once.
const mayReport = createReportThrottle({ intervalMs: 10 * 60_000 });
function report(error: unknown, guildId: string): void {
  if (mayReport(errorFingerprint(error))) reportError(error, "discord-bot chat commands: run", { guildId });
}

const noPings = { parse: [] };

/** Somebody used a slash command. False when it isn't one of these. Throws when that can't be read. */
export async function runSlashCommand(interaction: ChatInputCommandInteraction): Promise<boolean> {
  if (!interaction.inCachedGuild()) return false;
  const found = await findSlashCommand(interaction.guildId, interaction.commandName);
  if (!found) return false;
  if (!personMay(interaction.guildId, interaction.user.id)) return tell(interaction, TOO_MANY).then(() => true);
  if (!serverMay(interaction.guildId, "chat_command")) return tell(interaction, TRY_LATER).then(() => true);

  const text = interaction.options.getString(COMMAND_TEXT_OPTION)?.trim() ?? "";
  const use = {
    name: interaction.commandName,
    text,
    // An old thread isn't in the bot's memory, so it has no name here.
    channel: { id: interaction.channelId, name: interaction.channel?.name ?? "" },
    at: interaction.createdAt,
    id: interaction.id,
  };
  const work = runFor(found.server, found.command, interaction.member, use).then(
    (result) => {
      if (result.kind !== "answer") return { said: refusal(result), isAnswer: false };
      // Discord wants an answer. The workflow says the rest, so this one is only for who used it.
      if (result.start) return { said: { content: DEFAULT_REPLY }, isAnswer: false };
      return { said: { content: result.text || "Done." }, isAnswer: true };
    },
    (error: unknown) => {
      report(error, interaction.guildId);
      return { said: { content: TRY_LATER }, isAnswer: false };
    },
  );
  const inTime = await Promise.race([work, Bun.sleep(ANSWER_WITHIN_MS).then(() => null)]);
  if (inTime) {
    const flags = inTime.isAnswer ? undefined : MessageFlags.Ephemeral;
    await answer(() => interaction.reply({ ...inTime.said, flags, allowedMentions: noPings }));
    return true;
  }
  // Twitch takes its time. Whether everyone sees the answer has to be said now, and most answers are for everyone.
  if ((await answer(() => interaction.deferReply())) !== "yes") return true;
  const { said } = await work;
  await interaction.editReply({ ...said, allowedMentions: noPings });
  return true;
}
