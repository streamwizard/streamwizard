import { describe, expect, it } from "bun:test";
import { createServerTestClient, type TestRow } from "../../../lib/server-test-client";
import { failRecap, giveBackRecap, markRecapPosted, retryRecapLater, saveRecapPart } from "./recap";

// Which streams are in one recap and when it is due is up to the database:
// supabase/tests/database/discord_recap_parts.test.sql.

const NOW = "2027-03-01T12:00:00.000Z";
const LATER = new Date("2027-03-01T12:15:00.000Z");
const KEY = { guild_id: "one", stream_id: "s1" };

const recap = (values: TestRow = {}): TestRow => ({ ...KEY, state: "sending", attempts: 1, channel_id: null, claimed_at: NOW, ...values });
const setUp = (...recaps: TestRow[]) => createServerTestClient({ discord_recap_posts: recaps });

it("hands a stream to the database", async () => {
  const { client, calls } = setUp();
  await saveRecapPart(client, { guildId: "one", streamId: "s1" });
  expect(calls).toEqual([{ name: "save_discord_recap_part", args: { p_guild_id: "one", p_stream_id: "s1" } }]);
});

describe("a recap that is being sent", () => {
  it("stays posted once it is", async () => {
    const { client, tables } = setUp(recap(), recap({ stream_id: "s9" }));
    await markRecapPosted(client, KEY, { channelId: "c1", messageId: "m1" });
    await markRecapPosted(client, KEY, { channelId: "c1", messageId: "m2" });
    await failRecap(client, KEY);
    expect(tables.discord_recap_posts).toMatchObject([{ state: "posted", channel_id: "c1", message_id: "m1" }, { state: "sending" }]);
  });

  it("keeps the channel it may be in for the next try", async () => {
    const { client, tables } = setUp(recap({ attempts: 2 }));
    await retryRecapLater(client, KEY, LATER, "c1");
    expect(tables.discord_recap_posts).toEqual([recap({ attempts: 2, channel_id: "c1", claimed_at: null, next_attempt_at: LATER.toISOString() })]);
  });

  it("starts over when it certainly isn't in Discord, unless somebody else is sending it by now", async () => {
    const { client, tables } = setUp(recap(), recap({ stream_id: "s2", attempts: 2 }));
    for (const stream_id of ["s1", "s2"]) await giveBackRecap(client, { ...KEY, stream_id, attempts: 1 }, LATER);
    expect(tables.discord_recap_posts).toEqual([
      recap({ attempts: 0, claimed_at: null, next_attempt_at: LATER.toISOString() }),
      recap({ stream_id: "s2", attempts: 2 }),
    ]);
  });
});
