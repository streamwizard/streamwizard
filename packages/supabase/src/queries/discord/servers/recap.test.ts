import { afterEach, beforeEach, describe, expect, it, setSystemTime } from "bun:test";
import { createServerTestClient, type TestRow } from "../../../lib/server-test-client";
import { failRecap, joinWaitingRecap, markRecapPosted, queueRecap } from "./recap";

const NOW = new Date("2027-03-01T12:00:00.000Z");
const minutes = (count: number) => new Date(NOW.getTime() + count * 60_000);
const HOLD = minutes(48 * 60);
beforeEach(() => void setSystemTime(NOW));
afterEach(() => void setSystemTime());

const recap = (values: TestRow = {}): TestRow => ({
  guild_id: "one",
  stream_id: "s1",
  stream_ids: ["s1"],
  state: "waiting",
  due_at: minutes(20).toISOString(),
  ...values,
});
const setUp = (...recaps: TestRow[]) => createServerTestClient({ discord_recap_posts: recaps });
const join = (client: ReturnType<typeof setUp>["client"], streamId = "s2", guildId = "one") =>
  joinWaitingRecap(client, { guildId, streamId, startedAt: NOW, holdUntil: HOLD });

describe("joinWaitingRecap", () => {
  it("adds a part to the recap that waits and holds it", async () => {
    const { client, tables } = setUp(recap());
    expect(await join(client)).toBe(true);
    expect(await join(client)).toBe(true);
    expect(tables.discord_recap_posts).toEqual([recap({ stream_ids: ["s1", "s2"], due_at: HOLD.toISOString() })]);
  });

  it("leaves a recap alone that is due, sent or from another server", async () => {
    const recaps = [recap({ due_at: minutes(-1).toISOString() }), recap({ stream_id: "s0", state: "posted" }), recap({ guild_id: "two" })];
    const { client, tables } = setUp(...recaps.map((row) => ({ ...row })));
    expect(await join(client)).toBe(false);
    expect(tables.discord_recap_posts).toEqual(recaps);
  });

  it("keeps both parts when two start at the same moment", async () => {
    const { client, tables } = setUp(recap());
    expect(await Promise.all([join(client, "s2"), join(client, "s3")])).toEqual([true, true]);
    expect([...(tables.discord_recap_posts?.[0]?.stream_ids as string[])].sort()).toEqual(["s1", "s2", "s3"]);
  });
});

describe("queueRecap", () => {
  it("makes a recap once, however often the stream ends", async () => {
    const { client, tables } = setUp();
    await queueRecap(client, { guildId: "one", streamId: "s1", dueAt: minutes(20) });
    await queueRecap(client, { guildId: "one", streamId: "s1", dueAt: minutes(25) });
    expect(tables.discord_recap_posts).toMatchObject([{ stream_id: "s1", stream_ids: ["s1"], state: "waiting", due_at: minutes(25).toISOString() }]);
  });

  it("moves the recap a later part joined", async () => {
    const { client, tables } = setUp(recap({ stream_ids: ["s1", "s2"], due_at: HOLD.toISOString() }));
    await queueRecap(client, { guildId: "one", streamId: "s2", dueAt: minutes(20) });
    expect(tables.discord_recap_posts).toEqual([recap({ stream_ids: ["s1", "s2"] })]);
  });

  it("doesn't bring back one that went out", async () => {
    const sent = recap({ state: "posted" });
    const { client, tables } = setUp({ ...sent });
    await queueRecap(client, { guildId: "one", streamId: "s1", dueAt: minutes(90) });
    expect(tables.discord_recap_posts).toEqual([sent]);
  });
});

it("keeps a posted recap posted", async () => {
  const { client, tables } = setUp(recap({ state: "sending" }), recap({ stream_id: "s9", state: "sending" }));
  const key = { guild_id: "one", stream_id: "s1" };
  await markRecapPosted(client, key, { channelId: "c1", messageId: "m1" });
  await markRecapPosted(client, key, { channelId: "c1", messageId: "m2" });
  await failRecap(client, key);
  expect(tables.discord_recap_posts).toMatchObject([{ state: "posted", channel_id: "c1", message_id: "m1" }, { state: "sending" }]);
});
