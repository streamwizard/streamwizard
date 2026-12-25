import { beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { discordAnswers, idsIn, inServer, resetBot, servers, settle, startQuietBot } from "@/test/fake-bot";
import { outage, rowsOf } from "@/test/fake-database";
import { messageAnswers, posted, refusal, resetMessages } from "@/test/fake-messages";
import type { Client, Guild } from "discord.js";

const { placeLinkPanel } = await import("./link-panel");

const SERVER = "10000000000000008";
const ids = idsIn(SERVER);

let client: Client<true>;
let guild: Guild;

const saved = () => {
  const { link_channel_id: channelId, link_message_id: messageId } = rowsOf("discord_server_settings")[0]!;
  return { channelId, messageId };
};
const inDiscord = () => posted.map(({ channelId, id: messageId }) => ({ channelId, messageId }));
const isPost = (method: string, path: string) => method === "POST" && path.endsWith("/messages");

beforeAll(async () => {
  client = await startQuietBot();
});
beforeEach(async () => {
  await settle();
  resetBot();
  resetMessages();
  inServer(SERVER);
  await settle();
  guild = client.guilds.cache.get(SERVER)!;
  rowsOf("discord_server_settings").push({ guild_id: SERVER, link_channel_id: null, link_message_id: null });
});

describe("the message to connect a Twitch account", () => {
  test("has one button, to our website", async () => {
    const place = await placeLinkPanel(guild, ids.general);
    expect(inDiscord()).toEqual([place as { channelId: string; messageId: string }]);
    expect(saved()).toEqual(place);
    expect(posted[0]!.body).toMatchObject({
      allowed_mentions: { parse: [] },
      components: [
        {
          type: 1,
          components: [
            {
              type: 2,
              style: 5,
              label: "Connect Twitch",
              url: expect.stringMatching(/^https?:\/\/[^/]+\/discord\/link$/),
            },
          ],
        },
      ],
    });
  });

  test("stays one message when it is posted again in the same channel", async () => {
    const first = await placeLinkPanel(guild, ids.general);
    expect(await placeLinkPanel(guild, ids.general)).toEqual(first);
    expect(posted).toHaveLength(1);
  });

  test("comes back when somebody deleted it in Discord", async () => {
    const first = await placeLinkPanel(guild, ids.general);
    posted.length = 0;
    const again = await placeLinkPanel(guild, ids.general);
    expect(again.messageId).not.toBe(first.messageId);
    expect(inDiscord()).toEqual([again as { channelId: string; messageId: string }]);
    expect(saved()).toEqual(again);
  });

  test("is in the new channel before it goes from the old one", async () => {
    await placeLinkPanel(guild, ids.general);
    let whenDeleted: string[] = [];
    messageAnswers.with = (method) => {
      if (method === "DELETE") whenDeleted = posted.map(({ channelId }) => channelId);
      return null;
    };
    const place = await placeLinkPanel(guild, ids.ticket);
    expect(whenDeleted).toEqual([ids.general, ids.ticket]);
    expect(inDiscord()).toEqual([place as { channelId: string; messageId: string }]);
    expect(saved()).toEqual(place);
  });

  test("stays where it is when the new channel can't be used", async () => {
    const place = await placeLinkPanel(guild, ids.general);
    messageAnswers.with = (method, path) => (isPost(method, path) ? refusal(403, 50013) : null);
    await expect(placeLinkPanel(guild, ids.ticket)).rejects.toMatchObject({ code: "channel" });
    await expect(placeLinkPanel(guild, ids.lobby)).rejects.toMatchObject({ code: "channel" });
    expect(inDiscord()).toEqual([place as { channelId: string; messageId: string }]);
    expect(saved()).toEqual(place);
  });

  test("a move that can't delete the old one is still a move, and says what is left", async () => {
    await placeLinkPanel(guild, ids.general);
    messageAnswers.with = (method) => (method === "DELETE" ? refusal(403, 50001) : null);
    await expect(placeLinkPanel(guild, ids.ticket)).rejects.toMatchObject({ code: "partly_sent" });
    expect(saved()).toEqual({ channelId: ids.ticket, messageId: posted[1]!.id });
  });

  test("isn't left behind in Discord when it can't be saved", async () => {
    outage.of = () => false;
    messageAnswers.with = (method, path) => {
      if (isPost(method, path)) outage.of = (name) => name === "discord_server_settings";
      return null;
    };
    await expect(placeLinkPanel(guild, ids.general)).rejects.toThrow();
    expect(posted).toEqual([]);
  }, 10_000);

  test("is there once when Discord's answer got lost", async () => {
    const usual = discordAnswers.with!;
    let isLost = false;
    discordAnswers.with = (method, path) => {
      const answer = usual(method, path);
      if (!isPost(method, path) || isLost) return answer;
      isLost = true;
      return new Response("", { status: 502 });
    };
    const place = await placeLinkPanel(guild, ids.general);
    expect(isLost).toBe(true);
    expect(inDiscord()).toEqual([place as { channelId: string; messageId: string }]);
  });

  test("two requests at once leave one message", async () => {
    const results = await Promise.allSettled([placeLinkPanel(guild, ids.general), placeLinkPanel(guild, ids.general)]);
    expect(results.map(({ status }) => status)).toEqual(["fulfilled", "rejected"]);
    expect(posted).toHaveLength(1);
  });
});

describe("taking it away", () => {
  test("deletes it and forgets where it was, also when it was gone already", async () => {
    await placeLinkPanel(guild, ids.general);
    expect(await placeLinkPanel(guild, null)).toEqual({ channelId: null, messageId: null });
    expect(posted).toEqual([]);
    expect(saved()).toEqual({ channelId: null, messageId: null });

    await placeLinkPanel(guild, ids.general);
    posted.length = 0;
    expect(await placeLinkPanel(guild, null)).toEqual({ channelId: null, messageId: null });
    expect(await placeLinkPanel(guild, null)).toEqual({ channelId: null, messageId: null });
  });

  test("without an answer from Discord it isn't forgotten", async () => {
    const place = await placeLinkPanel(guild, ids.general);
    messageAnswers.with = (method) => (method === "DELETE" ? refusal(401, 0) : null);
    await expect(placeLinkPanel(guild, null)).rejects.toThrow();
    expect(saved()).toEqual(place);
    expect(servers.has(SERVER)).toBe(true);
  });
});
