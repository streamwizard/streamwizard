import { beforeEach, describe, expect, test } from "bun:test";
import { MessageType, PermissionFlagsBits, SnowflakeUtil } from "discord.js";
import * as bot from "@/test/fake-bot";
import type { Row } from "@/test/fake-database";
import { addServer, addWorkflow, events, queued, redis, save } from "./test-support";

const client = await bot.startBot();
const { startWorkflows } = await import("./jobs");
const { findEndedPolls } = await import("./polls");
const { resetLimits } = await import("./limits");
startWorkflows(client);

const ENDED = "discord.poll_ended";
const HOUR = 60 * 60_000;
let server: string;
/** What the bot asked Discord about messages. */
let asked: string[];
/** What Discord answers, by path. */
let answers: Record<string, () => Response>;

beforeEach(() => {
  bot.resetBot();
  resetLimits();
  queued.length = 0;
  redis.is = "fine";
  server = addServer();
  asked = [];
  answers = {};
  bot.discordAnswers.with = (method, path) => {
    if (method !== "GET" || !path.includes("/messages")) return null;
    asked.push(path);
    return answers[path.split("?")[0] ?? ""]?.() ?? null;
  };
});

const general = () => bot.idsIn(server).general;
const idAt = (at: number): string => String(SnowflakeUtil.generate({ timestamp: at }));
const field = (name: string, value: string | number) => ({ name, value: String(value), inline: false });
const WON = [field("poll_question_text", "Next game?"), field("victor_answer_votes", 3), field("total_votes", 4), field("victor_answer_id", 2), field("victor_answer_text", "Mario Kart")];
const TIED = [field("poll_question_text", "Next game?"), field("victor_answer_votes", 2), field("total_votes", 5)];

/** Discord's message under a poll that ended. */
function result(pollId: string, fields: object[] = WON, patch: Row = {}): Row {
  return bot.messagePayload(server, "", {
    id: idAt(Date.now()),
    type: MessageType.PollResult,
    message_reference: { type: 0, channel_id: general(), message_id: pollId, guild_id: server },
    embeds: [{ type: "poll_result", fields }],
    ...patch,
  });
}
const poll = (id: string, ...votes: number[]) =>
  Response.json({
    ...bot.messagePayload(server, "", { id }),
    poll: {
      question: { text: "Next game?" },
      answers: votes.map((_, i) => ({ answer_id: i + 1, poll_media: { text: `Answer ${i + 1}` } })),
      expiry: null,
      allow_multiselect: false,
      layout_type: 1,
      results: { is_finalized: true, answer_counts: votes.map((count, i) => ({ id: i + 1, count, me_voted: false })) },
    },
  });

async function ends(message: Row): Promise<void> {
  bot.gateway("MESSAGE_CREATE", message);
  await bot.settle();
}

describe("a poll ends", () => {
  test("starts the workflow with the winner Discord names, without a question to Discord", async () => {
    addWorkflow(server, ENDED, { serverId: server });
    await save(server);
    const id = idAt(Date.now() - HOUR);
    await ends(result(id));
    await ends(result(id));
    expect(events()).toMatchObject([
      { type: ENDED, id: `poll-${id}`, data: { messageId: id, channel: { id: general() }, question: "Next game?", winner: "Mario Kart", winnerVotes: 3, winnerPercent: 75, totalVotes: 4, isTie: false } },
    ]);
    expect(asked).toEqual([]);
  });

  test("at a tie it asks the poll for the first of the answers that tied", async () => {
    addWorkflow(server, ENDED, { serverId: "" });
    await save(server);
    const id = idAt(Date.now() - HOUR);
    answers[`/channels/${general()}/messages/${id}`] = () => poll(id, 1, 2, 2);
    await ends(result(id, TIED));
    expect(events()).toMatchObject([{ data: { winner: "Answer 2", winnerVotes: 2, totalVotes: 5, isTie: true } }]);
    // Never who voted.
    expect(asked.every((path) => !path.includes("/polls/"))).toBe(true);
  });

  test("a tie of a poll that was deleted still counts, without a winner; no votes is no tie", async () => {
    addWorkflow(server, ENDED, { serverId: "" });
    await save(server);
    const [gone, empty] = [idAt(Date.now() - HOUR), idAt(Date.now() - 2 * HOUR)];
    answers[`/channels/${general()}/messages/${gone}`] = () => Response.json({ message: "Unknown Message", code: 10008 }, { status: 404 });
    await ends(result(gone, TIED));
    await ends(result(empty, [field("poll_question_text", "Next game?"), field("victor_answer_votes", 0), field("total_votes", 0)]));
    expect(events()).toMatchObject([
      { data: { winner: "", winnerVotes: 2, totalVotes: 5, isTie: true } },
      { data: { winner: "", winnerVotes: 0, totalVotes: 0, isTie: false } },
    ]);
  });

  test("nothing without a workflow for it, for another message, or in another server of the streamer", async () => {
    await save(server);
    await ends(result(idAt(Date.now() - HOUR)));
    addWorkflow(server, ENDED, { serverId: addServer() });
    await save(server);
    await ends(result(idAt(Date.now() - HOUR)));
    await ends(result(idAt(Date.now() - HOUR), WON, { type: MessageType.Default }));
    expect(queued).toEqual([]);
  });

  test("a poll of the bot that a workflow ends at once starts nothing, so a workflow can't go round and round", async () => {
    addWorkflow(server, ENDED, { serverId: "" });
    await save(server);
    const author = { id: bot.BOT_ID, username: "bot", discriminator: "0", avatar: null, bot: true };
    await ends(result(idAt(Date.now() - 5_000), WON, { author }));
    expect(queued).toEqual([]);
    await ends(result(idAt(Date.now() - HOUR), WON, { author }));
    expect(events()).toHaveLength(1);
  });
});

describe("the bot was away", () => {
  const lookBack = async (...messages: Row[]) => {
    bot.gateway("GUILD_ROLE_UPDATE", { guild_id: server, role: bot.rolePayload(server, PermissionFlagsBits.ViewChannel | PermissionFlagsBits.ReadMessageHistory) });
    const guild = client.guilds.cache.get(server)!;
    const channel = guild.channels.cache.get(general());
    if (!channel?.isTextBased()) throw new Error("no channel to write in");
    channel.lastMessageId = idAt(Date.now() - 1000);
    answers[`/channels/${general()}/messages`] = () => Response.json(messages);
    findEndedPolls(guild);
    await bot.settle();
  };
  const at = (time: number) => ({ id: idAt(time), timestamp: new Date(time).toISOString() });

  test("finds the polls that ended in the meantime, and one it heard already stays one event", async () => {
    addWorkflow(server, ENDED, { serverId: "" });
    await save(server);
    const [heard, missed, old] = [idAt(Date.now() - 3 * HOUR), idAt(Date.now() - 4 * HOUR), idAt(Date.now() - 40 * HOUR)];
    await ends(result(heard));
    await lookBack(
      result(heard, WON, at(Date.now() - HOUR)),
      bot.messagePayload(server, "hi", at(Date.now() - HOUR)),
      result(missed, WON, at(Date.now() - 2 * HOUR)),
      result(old, WON, at(Date.now() - 30 * HOUR)),
    );
    expect(events().map(({ id }) => id)).toEqual([`poll-${heard}`, `poll-${missed}`]);
  });

  test("a poll that ended before the workflow was switched on starts nothing", async () => {
    addWorkflow(server, ENDED, { serverId: "" }, { updated_at: new Date(Date.now() - HOUR).toISOString() });
    await save(server);
    await lookBack(result(idAt(Date.now() - 5 * HOUR), WON, at(Date.now() - 2 * HOUR)));
    expect(asked).toHaveLength(1);
    expect(queued).toEqual([]);
  });

  test("doesn't ask Discord anything without a workflow for it", async () => {
    await save(server);
    await lookBack(result(idAt(Date.now() - HOUR)));
    expect(asked).toEqual([]);
  });
});
