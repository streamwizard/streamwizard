import { beforeEach, describe, expect, test } from "bun:test";
import * as bot from "@/test/fake-bot";
import { rowsOf } from "@/test/fake-database";
import { addServer, addWorkflow, events, factsOf, person, queued, redis, save } from "./test-support";

const client = await bot.startBot();
const { BOT_MAY, botMay, goTo, hubRow, placeOf, resetVoice } = await import("@/modules/voice/fake-voice");
const { startWorkflows } = await import("./jobs");
const { resetLimits } = await import("./limits");
startWorkflows(client);

const JOINED = "discord.voice_joined";
const LEFT = "discord.voice_left";
const { MEMBER_ID, OTHER_ID } = bot;
let server: string;

beforeEach(() => {
  resetVoice();
  resetLimits();
  queued.length = 0;
  redis.is = "fine";
  server = addServer();
});

const talk = () => bot.idsIn(server).talk;
const lobby = () => bot.idsIn(server).lobby;
const go = (channelId: string | null, userId = MEMBER_ID) => goTo(server, userId, channelId);
/** Who joined or left which channel, in order. */
const heard = () => events().flatMap((event) => (event.type === JOINED || event.type === LEFT ? [[event.type, event.data.member.id, event.data.voice.id]] : []));

async function listenTo(...voiceIds: string[]): Promise<void> {
  for (const voiceId of voiceIds) for (const type of [JOINED, LEFT]) addWorkflow(server, type, { voiceId });
  await save(server);
}

describe("a voice channel", () => {
  test("starts the workflows of that channel when somebody comes and goes", async () => {
    await listenTo(talk());
    await go(talk());
    await go(null);
    expect(heard()).toEqual([[JOINED, MEMBER_ID, talk()], [LEFT, MEMBER_ID, talk()]]);
    expect(events()[0]?.data).toMatchObject({ server: { id: server }, member: { id: MEMBER_ID, accountCreatedAt: factsOf(MEMBER_ID).accountCreatedAt }, voice: { id: talk(), name: expect.any(String) } });
  });

  test("moving to another one is leaving and joining", async () => {
    await go(lobby());
    await listenTo(talk(), lobby());
    await go(talk());
    expect(heard()).toEqual([[LEFT, MEMBER_ID, lobby()], [JOINED, MEMBER_ID, talk()]]);
  });

  test("nothing for a channel no workflow listens to, a bot, or somebody who mutes", async () => {
    await listenTo(talk());
    await go(lobby());
    await go(talk(), bot.BOT_ID);
    await go(talk());
    queued.length = 0;
    bot.gateway("VOICE_STATE_UPDATE", { ...bot.voicePayload(server, MEMBER_ID, talk()), self_mute: true });
    await bot.settle();
    expect(heard()).toEqual([]);
  });

  test("a crowd that hops in and out can't flood the queue", async () => {
    await listenTo(talk());
    for (let i = 0; i < 310; i++) {
      bot.servers.get(server)!.members.set(person(i), []);
      bot.gateway("VOICE_STATE_UPDATE", bot.voicePayload(server, person(i), talk()));
    }
    await bot.settle();
    expect(queued).toHaveLength(300);
  });
});

describe("a channel the bot made", () => {
  beforeEach(async () => {
    rowsOf("discord_voice_hubs").push(hubRow(server));
    botMay(server, BOT_MAY);
    await listenTo(lobby());
  });

  test("counts as its lobby: getting one is joining once, and leaving it is leaving the lobby", async () => {
    await go(lobby());
    const own = placeOf(MEMBER_ID);
    expect(own).not.toBe(lobby());
    expect(heard()).toEqual([[JOINED, MEMBER_ID, lobby()]]);
    await go(null);
    expect(rowsOf("discord_voice_channels")).toEqual([]);
    expect(heard()).toEqual([[JOINED, MEMBER_ID, lobby()], [LEFT, MEMBER_ID, lobby()]]);
  });

  test("somebody who joins it joins the lobby, and hopping between two of them is nothing", async () => {
    await go(lobby());
    const first = placeOf(MEMBER_ID);
    await go(lobby(), OTHER_ID);
    queued.length = 0;
    await go(first, OTHER_ID);
    expect(heard()).toEqual([]);
    await go(talk(), OTHER_ID);
    expect(heard()).toEqual([[LEFT, OTHER_ID, lobby()]]);
  });
});
