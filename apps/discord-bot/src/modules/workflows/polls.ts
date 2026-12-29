import { DiscordAPIError, type Guild, type GuildBasedChannel, type Message, MessageType, PermissionFlagsBits, RESTJSONErrorCodes, SnowflakeUtil } from "discord.js";
import { pollEnded, pollResult, type PollResult } from "@repo/workflows/events/discord";
import { atMost } from "@/lib/at-most";
import { readServerAccess } from "@/modules/servers/access";
import { handIn, inBackground, reportWorkflowError } from "./hand-in";
import { serverMay } from "./limits";
import { freshTriggers, knownTriggers, triggersIn, type LiveTriggers } from "./live-triggers";
import { workflowServer, type WorkflowServer } from "./server";

// "A poll ends". Discord posts a message with the result under a poll that
// ended, also under one of a bot. It has the totals, so the bot never hears or
// asks who voted for what.

const ENDED = "discord.poll_ended";
/** How far back the bot looks after it was away. The engine remembers what it had for a day, so nothing starts twice. */
const LOOK_BACK_MS = 12 * 60 * 60_000;
/** The most messages Discord gives at once. */
const PAGE = 100;
/** Only a workflow ends a poll of the bot itself, and one that does so at once can start itself again and again. */
const OWN_POLL_MS = 60_000;

/** What Discord answers when the poll was deleted, or the bot may not look there. */
const CLOSED: ReadonlySet<number | string> = new Set([RESTJSONErrorCodes.UnknownMessage, RESTJSONErrorCodes.UnknownChannel, RESTJSONErrorCodes.MissingAccess, RESTJSONErrorCodes.MissingPermissions]);
const isClosed = (error: unknown): boolean => error instanceof DiscordAPIError && CLOSED.has(error.code);

const twoChannelsAtOnce = atMost(2);

/** The poll as Discord counted it, or null when the bot can't see it any more. */
async function askPoll(message: Message<true>, pollId: string): Promise<PollResult | null> {
  try {
    const { poll } = await message.channel.messages.fetch({ message: pollId, cache: false, force: true });
    if (!poll) return null;
    const answers = [...poll.answers.values()].sort((a, b) => a.id - b.id);
    return pollResult({
      question: poll.question.text ?? "",
      answers: answers.map(({ text, emoji, voteCount }) => ({ text: text ?? emoji?.name ?? "", votes: voteCount })),
    });
  } catch (error) {
    // What the message itself says is still true.
    if (!isClosed(error)) reportWorkflowError(error, "poll", message.guildId);
    return null;
  }
}

/** The result in Discord's message. At a tie it doesn't say which answers tied, so then the poll is asked. */
async function resultIn(message: Message<true>, pollId: string): Promise<PollResult> {
  const fields = new Map(message.embeds[0]?.fields.map(({ name, value }) => [name, value]));
  const count = (name: string) => Number.parseInt(fields.get(name) ?? "", 10) || 0;
  const said = {
    question: fields.get("poll_question_text") ?? "",
    winner: fields.get("victor_answer_text") || fields.get("victor_answer_emoji_name") || "",
    winnerVotes: count("victor_answer_votes"),
    totalVotes: count("total_votes"),
  };
  const isTie = !fields.has("victor_answer_id") && said.totalVotes > 0;
  return (isTie && (await askPoll(message, pollId))) || { ...said, isTie };
}

async function handInResult(server: WorkflowServer, message: Message<true>, pollId: string): Promise<void> {
  const { guild, broadcasterId } = server;
  const { channel, createdAt } = message;
  const result = await resultIn(message, pollId);
  await handIn(server, pollEnded({ broadcasterId, server: { id: guild.id, name: guild.name }, channel: { id: channel.id, name: channel.name }, messageId: pollId, result, at: createdAt }));
}

/** The message with the poll this is the result of. Null for any other message. */
function pollOf(message: Message): string | null {
  const pollId = message.type === MessageType.PollResult ? message.reference?.messageId : undefined;
  if (!pollId) return null;
  const isOwn = message.author.id === message.client.user.id;
  return isOwn && message.createdTimestamp - SnowflakeUtil.timestampFrom(pollId) < OWN_POLL_MS ? null : pollId;
}

/** For every message. */
export async function hearPollResult(message: Message): Promise<void> {
  const pollId = pollOf(message);
  if (!pollId || !message.inGuild()) return;
  const { guildId } = message;
  inBackground("poll", guildId, async () => {
    const server = workflowServer(guildId, await readServerAccess(guildId));
    if (!server || triggersIn(server, await knownTriggers(), ENDED).length === 0 || !serverMay(guildId, ENDED)) return;
    await handInResult(server, message, pollId);
  });
}

/** From when a poll that ended can start something here: not from before the first workflow for it was made. Null without one. */
function lookFrom(server: WorkflowServer, triggers: LiveTriggers): number | null {
  const made = triggersIn(server, triggers, ENDED).map(({ createdAt }) => Date.parse(createdAt));
  return made.length === 0 ? null : Math.max(Date.now() - LOOK_BACK_MS, Math.min(...made));
}

/** The results in a channel since `from`, the oldest first. Nothing where nobody wrote since, or where the bot may not look back. */
async function resultsIn(channel: GuildBasedChannel, from: number): Promise<Message<true>[]> {
  const { me } = channel.guild.members;
  if (!channel.isTextBased() || !channel.lastMessageId || SnowflakeUtil.timestampFrom(channel.lastMessageId) < from) return [];
  if (!me || !channel.permissionsFor(me).has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory])) return [];
  try {
    const messages = await channel.messages.fetch({ limit: PAGE, cache: false });
    return [...messages.values()].filter(({ createdTimestamp }) => createdTimestamp >= from).reverse();
  } catch (error) {
    if (!isClosed(error)) reportWorkflowError(error, "polls in a channel", channel.guild.id);
    return [];
  }
}

/** The polls that ended while the bot was away, in a server with a workflow for them. One that was heard already is the same event, so it starts nothing. */
export function findEndedPolls(guild: Guild): void {
  inBackground("ended polls", guild.id, async () => {
    const server = workflowServer(guild.id, await readServerAccess(guild.id));
    const from = server && lookFrom(server, await freshTriggers());
    if (!server || from === null) return;
    const inChannel = async (channel: GuildBasedChannel) => {
      for (const message of await resultsIn(channel, from)) {
        const pollId = pollOf(message);
        if (pollId && serverMay(guild.id, ENDED)) await handInResult(server, message, pollId);
      }
    };
    await Promise.all([...guild.channels.cache.values()].map((channel) => twoChannelsAtOnce(() => inChannel(channel))));
  });
}
