import { describe, expect, test } from "bun:test";
import { discordButtonClicked, discordCommandUsed } from "@repo/workflows/catalog/discord-triggers";
import { flowSchedule } from "@repo/workflows/catalog/schedule";
import { twitchRaid } from "@repo/workflows/catalog/twitch";
import { eventMember } from "@repo/workflows/events/person";
import type { WaitSettings } from "@repo/workflows/waits/waits";
import { type FindLinkedViewer, findWaitMatch } from "./match";

const VIEWER = { discord_user_id: "200000000000000003", twitch_user_id: "67890", twitch_login: "sampleviewer", twitch_display_name: "SampleViewer", guildIds: ["100000000000000001"] };
const follow: WaitSettings = { event: "stream.follow", who: "same", command: "", button: "" };
const run = (startedBy: typeof twitchRaid.sample) => ({ startedBy, definition: { nodes: [] }, outputs: {} });
const never: FindLinkedViewer = () => Promise.reject(new Error("nobody had to be looked up"));

describe("who a run waits for", () => {
  test("the same person on the same platform needs no lookup", async () => {
    expect(await findWaitMatch(follow, run(twitchRaid.sample), never)).toEqual({ personId: "67890" });
  });

  test("a Discord member who has to do something on Twitch is found by their link", async () => {
    const asked: unknown[] = [];
    const match = await findWaitMatch(follow, run(discordCommandUsed.sample), async (account) => {
      asked.push(account);
      return VIEWER;
    });
    expect(match).toEqual({ personId: VIEWER.twitch_user_id });
    expect(asked).toEqual([{ discordUserId: eventMember(discordCommandUsed.sample)?.id }]);
    expect(await findWaitMatch(follow, run(discordButtonClicked.sample), async () => null)).toEqual({ never: expect.stringContaining("haven't connected") });
  });

  test("without a person, or for anyone, nobody is looked up", async () => {
    expect(await findWaitMatch(follow, run(flowSchedule.sample), never)).toEqual({});
    expect(await findWaitMatch({ ...follow, who: "anyone" }, run(discordCommandUsed.sample), never)).toEqual({});
  });
});
