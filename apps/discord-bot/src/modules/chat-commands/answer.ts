import { type ChatInputCommandInteraction, type InteractionReplyOptions, MessageFlags } from "discord.js";
import { reportError } from "@repo/sentry";
import { createReportThrottle, errorFingerprint } from "@repo/sentry/throttle";
import { COMMAND_TEXT_OPTION, defaultReply } from "@repo/workflows/catalog/discord-command";
import type { NeutralEventOf } from "@repo/workflows/events/types";
import { answer, tell, TRY_LATER } from "@/modules/interactions/answers";
import { viewerLinkRow } from "@/modules/viewer-link/link-page";
import { TOO_MANY } from "@/modules/workflows/commands";
import { handIn, keepOpenFor } from "@/modules/workflows/hand-in";
import { personMay, serverMay } from "@/modules/workflows/limits";
import { type CommandServer, findSlashCommand } from "./lookup";
import { type DiscordCommandResult, runFor } from "./run";

// A command of the streamer, used with "/". A "!name" in a channel is for Twitch
// chat only. Nothing of what somebody types is saved.

/** Discord waits three seconds for a first answer. */
const ANSWER_WITHIN_MS = 2_000;

type Said = Pick<InteractionReplyOptions, "content" | "components">;

const CONNECT: Said = { content: "Connect your Twitch account to use this.", components: [viewerLinkRow()] };

/** What somebody gets instead of an answer. */
function refusal(result: Exclude<DiscordCommandResult, { kind: "answer" | "starts" }>): Said {
  switch (result.kind) {
    case "not_linked":
      return CONNECT;
    case "not_allowed":
      return { content: "You can't use this command." };
    case "cooling_down":
      return { content: "That was just used. Try again in a moment." };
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

type Outcome = { said: Said; isAnswer: boolean; event?: NeutralEventOf<"command.used"> };

/** Starts the workflow, if there is one. After the first answer, because the workflow's own one goes in its place. */
async function start(interaction: ChatInputCommandInteraction, server: CommandServer, { event }: Outcome): Promise<void> {
  if (!event) return;
  const { applicationId, token } = interaction;
  await keepOpenFor(
    handIn(server, event, { applicationId, token }).then(async (isTaken) => {
      if (!isTaken) await interaction.editReply({ content: TRY_LATER });
    }),
  );
}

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
    (result): Outcome => {
      if (result.kind === "answer") return { said: { content: result.text || "Done." }, isAnswer: true };
      if (result.kind !== "starts") return { said: refusal(result), isAnswer: false };
      // Discord wants an answer at once. The workflow's own one takes its place, so then everybody may see it.
      return { said: { content: defaultReply(interaction.commandName) }, isAnswer: result.answers, event: result.event };
    },
    (error: unknown): Outcome => {
      report(error, interaction.guildId);
      return { said: { content: TRY_LATER }, isAnswer: false };
    },
  );
  const inTime = await Promise.race([work, Bun.sleep(ANSWER_WITHIN_MS).then(() => null)]);
  if (inTime) {
    const flags = inTime.isAnswer ? undefined : MessageFlags.Ephemeral;
    const answered = await answer(() => interaction.reply({ ...inTime.said, flags, allowedMentions: noPings }));
    if (answered !== "too_late") await start(interaction, found.server, inTime);
    return true;
  }
  // Twitch takes its time. Whether everyone sees the answer has to be said now, and most answers are for everyone.
  if ((await answer(() => interaction.deferReply())) !== "yes") return true;
  const late = await work;
  await interaction.editReply({ ...late.said, allowedMentions: noPings });
  await start(interaction, found.server, late);
  return true;
}
