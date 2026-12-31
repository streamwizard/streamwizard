import { beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { discordAnswers, idsIn, inServer, resetBot, settle, startQuietBot } from "@/test/fake-bot";
import { deletePosts, posted, resetMessages } from "@/test/fake-messages";
import { createAnnouncement } from "@repo/discord-message";
import type { Client } from "discord.js";
import type { MessageChannel } from "../channel-checks";
import { postAnnouncement } from "./post";

// discord.js sends a message again by itself when Discord's answer gets lost.
// This one pings everyone, so it may be there only once.

const SERVER = "10000000000000009";
const ids = idsIn(SERVER);
const announcement = { ...createAnnouncement(), title: "News", body: "Hello all.", mention: { kind: "everyone" as const } };

let client: Client<true>;
let channel: MessageChannel;

/** Discord takes the next message, but its answer doesn't get through this many times. */
function loseAnswers(times: number): () => number {
  const usual = discordAnswers.with!;
  let lost = 0;
  discordAnswers.with = (method, path) => {
    const answer = usual(method, path);
    if (method !== "POST" || !path.endsWith("/messages") || lost === times) return answer;
    lost++;
    return new Response("", { status: 502 });
  };
  return () => lost;
}

beforeAll(async () => {
  client = await startQuietBot();
});
beforeEach(async () => {
  await settle();
  resetBot();
  resetMessages();
  inServer(SERVER);
  await settle();
  channel = client.channels.cache.get(ids.general) as MessageChannel;
});

describe("an announcement", () => {
  test("is there once when Discord's answer got lost", async () => {
    const lost = loseAnswers(2);
    const { messageId } = await postAnnouncement({ channel, announcement, values: {} });
    expect(lost()).toBe(2);
    expect(posted.map(({ id }) => id)).toEqual([messageId]);
  });

  test("that is sent fresh because the old message is gone is there once too", async () => {
    const { messageId: previousMessageId } = await postAnnouncement({ channel, announcement, values: {} });
    deletePosts(channel.id);
    loseAnswers(1);
    const { messageId, resent } = await postAnnouncement({ channel, announcement, values: {}, previousMessageId });
    expect(resent).toBe(true);
    expect(posted.map(({ id }) => id)).toEqual([messageId]);
  });

  test("can be posted again on purpose", async () => {
    const first = await postAnnouncement({ channel, announcement, values: {} });
    const second = await postAnnouncement({ channel, announcement, values: {} });
    expect(posted.map(({ id }) => id)).toEqual([first.messageId, second.messageId]);
  });
});
