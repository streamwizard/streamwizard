import { type ChatInputCommandInteraction, MessageFlags } from "discord.js";
import { builtinOf } from "@repo/commands/builtins";
import { COMMAND_TEXT_OPTION, defaultReply } from "@repo/workflows/catalog/discord-command";
import type { NeutralEventOf } from "@repo/workflows/events/types";
import { answer, tell, TRY_LATER } from "@/modules/interactions/answers";
import { useQueue } from "@/modules/queue/use";
import { TOO_MANY } from "@/modules/workflows/commands";
import { handIn, inBackground, keepOpenFor, takeFirstAnswer } from "@/modules/workflows/hand-in";
import { personMay, serverMay } from "@/modules/workflows/limits";
import { type CommandServer, findSlashCommand } from "./lookup";
import { refusal, reportCommandError, type Said } from "./refusals";
import { runFor } from "./run";
import { commandUses } from "./uses";

// A command of the streamer, used with "/". A "!name" in a channel is for Twitch
// chat only. Nothing of what somebody types is saved.

/** Discord waits three seconds for a first answer. */
const ANSWER_WITHIN_MS = 2_000;
/** How long people see "thinking…" while a workflow works on its answer. */
const THINKING_MS = 5_000;

const noPings = { parse: [] };

/** What stands under "used /name" now. The other copy of the bot may have put it there, so not editReply(): that wants its own reply. */
const replaceReply = (interaction: ChatInputCommandInteraction, said: Said) => interaction.webhook.editMessage("@original", { ...said, allowedMentions: noPings });

type Started = { commandId: string; event: NeutralEventOf<"command.used">; answers: boolean; giveBack(): void };
type Outcome = { said: Said; isAnswer: boolean; starts?: Started };

/**
 * Starts the workflow, if there is one. After the first reply, because the
 * workflow's answer goes in its place. One that answers gets "thinking…" as
 * that reply: a text would say "(edited)" once the answer is there. No answer
 * yet after a while, for any reason, then the bot says that it's running.
 */
async function start(interaction: ChatInputCommandInteraction, server: CommandServer, { said, starts }: Outcome): Promise<void> {
  if (!starts) return;
  const { applicationId, token } = interaction;
  const { commandId, event, answers, giveBack } = starts;
  let isTaken = false;
  await keepOpenFor(
    handIn(server, event, { applicationId, token }).then(async (taken) => {
      isTaken = taken;
      if (taken) return commandUses.record(commandId, "discord");
      giveBack();
      await replaceReply(interaction, { content: TRY_LATER });
    }),
  );
  if (!isTaken || !answers) return;
  await Bun.sleep(THINKING_MS);
  inBackground("answer a slow command", server.guildId, async () => {
    if (await takeFirstAnswer(server, event.id)) await replaceReply(interaction, said);
  });
}

/** Somebody used a slash command. False when it isn't one of these. Throws when that can't be read. */
export async function runSlashCommand(interaction: ChatInputCommandInteraction): Promise<boolean> {
  if (!interaction.inCachedGuild()) return false;
  const found = await findSlashCommand(interaction.guildId, interaction.commandName);
  if (!found) return false;
  if (!personMay(interaction.guildId, interaction.user.id)) return tell(interaction, TOO_MANY).then(() => true);
  if (!serverMay(interaction.guildId, "chat_command")) return tell(interaction, TRY_LATER).then(() => true);

  const does = builtinOf(found.command.builtin)?.does;
  if (does) return useQueue(interaction, found, does).then(() => true);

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
      if (result.kind === "answer") {
        commandUses.record(found.command.id, "discord");
        return { said: { content: result.text || "Done." }, isAnswer: true };
      }
      if (result.kind !== "starts") return { said: refusal(result), isAnswer: false };
      return { said: { content: defaultReply(interaction.commandName) }, isAnswer: result.answers, starts: { ...result, commandId: found.command.id } };
    },
    (error: unknown): Outcome => {
      reportCommandError(error, interaction.guildId);
      return { said: { content: TRY_LATER }, isAnswer: false };
    },
  );
  const inTime = await Promise.race([work, Bun.sleep(ANSWER_WITHIN_MS).then(() => null)]);
  if (inTime) {
    const flags = inTime.isAnswer ? undefined : MessageFlags.Ephemeral;
    const answered = await answer(() =>
      inTime.starts?.answers ? interaction.deferReply() : interaction.reply({ ...inTime.said, flags, allowedMentions: noPings }),
    );
    if (answered !== "too_late") await start(interaction, found.server, inTime);
    return true;
  }
  // Twitch takes its time. Whether everyone sees the answer has to be said now, and most answers are for everyone.
  if ((await answer(() => interaction.deferReply())) !== "yes") return true;
  const late = await work;
  if (!late.starts?.answers) await interaction.editReply({ ...late.said, allowedMentions: noPings });
  await start(interaction, found.server, late);
  return true;
}
