import {
  ActionRowBuilder,
  type ButtonBuilder,
  type ButtonInteraction,
  type ChatInputCommandInteraction,
  type GuildMember,
  LabelBuilder,
  MessageFlags,
  ModalBuilder,
  type ModalSubmitInteraction,
  TextInputBuilder,
  TextInputStyle,
} from "discord.js";
import type { BuiltinAction } from "@repo/commands/builtins";
import { type Command, defaultCommand } from "@repo/commands/schema";
import { createTwitchFacts } from "@repo/commands/twitch";
import { QUEUE_LIMITS } from "@repo/schemas/viewer-queue";
import { supabase } from "@repo/supabase";
import { getViewerQueue, joinQueue, type JoinedQueue, leaveQueue } from "@repo/supabase/queries/commands/viewer-queue";
import { findLinkedViewer } from "@repo/supabase/queries/discord/servers/viewers";
import { TwitchApi } from "@repo/twitch-api";
import { cutText } from "@repo/workflows/lib/text";
import { type CommandServer, commandServer } from "@/modules/chat-commands/lookup";
import { refusal, reportCommandError, type Said } from "@/modules/chat-commands/refusals";
import { runFor } from "@/modules/chat-commands/run";
import { commandUses } from "@/modules/chat-commands/uses";
import { answer, NOT_HERE, tell, TRY_LATER } from "@/modules/interactions/answers";
import { TOO_MANY } from "@/modules/workflows/commands";
import { personMay, serverMay } from "@/modules/workflows/limits";
import { joinButton, QUEUE_IDS } from "./card";
import { queueChanged } from "./changed";

// Joining and leaving the viewer queue in Discord: with /join and /leave, or
// with the buttons under the card. Only the person who does it sees the answer.

const NAME_FIELD = "name";
/** Discord waits three seconds for a first answer. */
const ANSWER_WITHIN_MS = 2_000;

type QueueInteraction = ChatInputCommandInteraction<"cached"> | ButtonInteraction<"cached"> | ModalSubmitInteraction<"cached">;
/** "ask_name": they have to say what they are called in the game first. */
type Outcome = Said | "ask_name";

const twitchOf = createTwitchFacts((broadcasterId) => new TwitchApi(broadcasterId));

/** Whether they go first in a queue that puts subscribers first. Null when that doesn't matter or nobody knows: they still get in then. */
async function isSubscriber({ userId, broadcasterId, guildId }: CommandServer, discordUserId: string): Promise<boolean | null> {
  if (!(await getViewerQueue(supabase, userId)).subs_first) return null;
  try {
    const viewer = await findLinkedViewer(supabase, userId, { discordUserId });
    return viewer && (await twitchOf(broadcasterId).subTier(viewer.twitch_user_id)) !== null;
  } catch (error) {
    reportCommandError(error, guildId);
    return null;
  }
}

function joinedText({ outcome, place }: JoinedQueue): Outcome {
  switch (outcome) {
    case "joined":
      return { content: `You're in, number ${place}. You get a message when it's your turn.` };
    case "already":
      return { content: `You're already in, number ${place}.` };
    case "closed":
      return { content: "The queue is closed right now." };
    case "full":
      return { content: "The queue is full. Try again later." };
    case "needs_name":
      return "ask_name";
  }
}

async function join(server: CommandServer, member: GuildMember, gameName: string | null): Promise<Outcome> {
  const { userId, guildId } = server;
  const joined = await joinQueue(supabase, userId, { discordUserId: member.id, guildId, name: member.displayName, gameName, isSubscriber: await isSubscriber(server, member.id) });
  if (joined.outcome === "joined" || joined.outcome === "already") queueChanged(userId);
  return joinedText(joined);
}

async function leave({ userId }: CommandServer, member: GuildMember): Promise<Outcome> {
  if (!(await leaveQueue(supabase, userId, { discordUserId: member.id }))) return { content: "You weren't in the queue." };
  queueChanged(userId);
  return { content: "You're out of the queue." };
}

const nameForm = () =>
  new ModalBuilder()
    .setCustomId(QUEUE_IDS.form)
    .setTitle("Join the queue")
    .addLabelComponents(
      new LabelBuilder()
        .setLabel("Your name in the game")
        .setTextInputComponent(new TextInputBuilder().setCustomId(NAME_FIELD).setStyle(TextInputStyle.Short).setMaxLength(QUEUE_LIMITS.gameName).setRequired(true)),
    );

/** For when it's too late for the form, or it came back empty. */
const ASK_NAME: Said = { content: "First say what your name is in the game.", components: [new ActionRowBuilder<ButtonBuilder>().addComponents(joinButton("Fill in your name"))] };

/** Somebody used one of the two. The limits are checked already. */
export async function useQueue(interaction: QueueInteraction, { server, command }: { server: CommandServer; command: Command }, does: BuiltinAction, gameName: string | null = null): Promise<void> {
  const { member, guildId, channelId, createdAt, id } = interaction;
  const run = async (): Promise<Outcome> => {
    // Who may use it, and when: the same as for every other command.
    const use = { name: command.names[0]!, text: "", channel: { id: channelId ?? "", name: "" }, at: createdAt, id };
    const result = await runFor(server, command, member, use);
    if (result.kind !== "answer") return result.kind === "starts" ? { content: TRY_LATER } : refusal(result);
    // A button of the card is not a command somebody used.
    if (interaction.isChatInputCommand()) commandUses.record(command.id, "discord");
    return does === "queue.join" ? join(server, member, gameName) : leave(server, member);
  };
  const work = run().catch((error: unknown): Outcome => {
    reportCommandError(error, guildId);
    return { content: TRY_LATER };
  });

  const flags = MessageFlags.Ephemeral;
  const inTime = await Promise.race([work, Bun.sleep(ANSWER_WITHIN_MS).then(() => null)]);
  if (inTime === "ask_name" && !interaction.isModalSubmit()) return void (await answer(() => interaction.showModal(nameForm())));
  if (inTime) return void (await answer(() => interaction.reply({ ...(inTime === "ask_name" ? ASK_NAME : inTime), flags })));
  if ((await answer(() => interaction.deferReply({ flags }))) !== "yes") return;
  const late = await work;
  await interaction.editReply(late === "ask_name" ? ASK_NAME : late);
}

/**
 * The command behind a button. The card is a switch of its own, so its buttons
 * also work when /join is off or has no place left. Who may join is what the
 * streamer picked for that command in Discord, if they did.
 */
function commandOf(server: CommandServer, id: "join" | "leave"): Command {
  const own = server.commands.find(({ builtin, onDiscord }) => builtin === id && onDiscord);
  return { ...(own ?? { ...defaultCommand(id), id: `queue-card-${id}`, updatedAt: null, workflow: null }), cooldown: defaultCommand(id).cooldown };
}

/** Somebody pressed a button of the card, or sent the form with their name. */
export async function pressQueue(interaction: ButtonInteraction | ModalSubmitInteraction): Promise<void> {
  if (!interaction.inCachedGuild()) return;
  const { guildId, user, customId } = interaction;
  if (!personMay(guildId, user.id)) return tell(interaction, TOO_MANY);
  if (!serverMay(guildId, "queue")) return tell(interaction, TRY_LATER);
  const server = await commandServer(guildId);
  if (!server) return tell(interaction, NOT_HERE);

  const id = customId === QUEUE_IDS.leave ? "leave" : "join";
  const typed = interaction.isModalSubmit() ? interaction.fields.getTextInputValue(NAME_FIELD) : "";
  const gameName = cutText(typed.replace(/\s+/g, " ").trim(), QUEUE_LIMITS.gameName) || null;
  await useQueue(interaction, { server, command: commandOf(server, id) }, `queue.${id}`, gameName);
}
