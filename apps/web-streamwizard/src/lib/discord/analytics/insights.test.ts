import { describe, expect, test } from "bun:test";
import type { AnalyticsChannel, AnalyticsDay, AnalyticsStream } from "@repo/supabase/queries/discord/servers/analytics";
import { readEmoji } from "./emoji";
import { growthSentence, leftEarlySentence } from "./growth";
import { insightsOf, shareText } from "./insights";
import { activeSentence, memberGroups, rankMembers, topThreeSentence } from "./members";
import { dayPoints, totalsOf, usualActive } from "./numbers";
import { addDays } from "./periods";

const row = (day: string, patch: Partial<AnalyticsDay>) =>
  ({ day, messages: 0, voice_seconds: 0, reactions: 0, joins: 0, leaves: 0, left_early: 0, replies: 0, files: 0, thread_messages: 0, counted_seconds: 86_400, live_seconds: 0, active_members: null, members: null, ...patch }) as AnalyticsDay;
const channel = (channel_id: string, messages: number, messages_before = 0): AnalyticsChannel => ({ channel_id, messages, messages_before, reactions: 0, voice_seconds: 0, voice_seconds_before: 0 });
const NOTHING = totalsOf([]);
const facts = { points: [], now: NOTHING, before: null, channels: [], streams: [] };
const textsOf = (changes: Partial<Parameters<typeof insightsOf>[0]>) => insightsOf({ ...facts, ...changes }).map(({ text, channelId = "", after = "" }) => text + channelId + after);

describe("what stands out", () => {
  test("is nothing when nothing happened", () => expect(insightsOf(facts)).toEqual([]));

  test("the busiest day, and the weekday when there are two of each", () => {
    // 1 March 2027 is a Monday.
    const rows = Array.from({ length: 14 }, (_, index) => row(addDays("2027-03-01", index), { messages: index % 7 === 5 ? 100 + index : 10, live_seconds: index === 12 ? 60 : 0 }));
    const points = (days: number) => dayPoints(rows, { from: "2027-03-01", to: addDays("2027-03-01", days - 1) });
    expect(textsOf({ points: points(14) })).toEqual([
      "Your busiest day was Saturday 13 March, with 112 messages. You were live that day.",
      "Saturday is usually your busiest day, with about 109 messages.",
    ]);
    expect(textsOf({ points: points(13) })).toHaveLength(1);
  });

  test("channels that change, only next to a period before", () => {
    const channels = [channel("a", 90, 30), channel("b", 10, 60), channel("c", 25)];
    const now = { ...NOTHING, messages: 125 };
    expect(textsOf({ channels, before: now })).toEqual(["Growing: a has 3 times as many messages.", "Getting quieter: b has 83% fewer messages.", "72% of all messages are in a."]);
    expect(textsOf({ channels })).toHaveLength(1);
    expect(textsOf({ channels: [channel("a", 40)], before: now })).toEqual(["Growing: a has 40 messages, and none in the period before."]);
  });

  test("the best stream, by the hour, and how much people answer", () => {
    const stream = (title: string, messages: number, hours: number) => ({ title, messages, started_at: "2027-03-02T10:00:00Z", ended_at: new Date(Date.parse("2027-03-02T10:00:00Z") + hours * 3_600_000).toISOString() }) as AnalyticsStream;
    const points = dayPoints([], { from: "2027-03-01", to: "2027-03-03" });
    expect(textsOf({ points, streams: [stream("Long", 100, 5), stream("Short", 90, 1), stream("Test", 50, 0.1)] })).toEqual(['People wrote most during your stream "Short": 90 messages an hour.']);
    expect(textsOf({ now: { ...NOTHING, messages: 100, replies: 25 } })).toEqual(["1 in 4 messages is an answer to somebody."]);
  });

  test("parts are said the way people say them", () => {
    expect([shareText(50, 100), shareText(1, 3), shareText(62, 100), shareText(22, 100), shareText(100, 100)]).toEqual(["half", "1 in 3", "62%", "22%", "100%"]);
  });
});

test("growth in words", () => {
  expect(growthSentence({ joins: 40, leaves: 17 })).toBe("Your server grew by 23 members: 40 joined and 17 left.");
  expect(growthSentence({ joins: 1, leaves: 2 })).toBe("Your server lost 1 member: 1 joined and 2 left.");
  expect(growthSentence({ joins: 2, leaves: 2 })).toBe("As many people joined as left: 2.");
  expect(leftEarlySentence({ leaves: 17, left_early: 5 })).toBe("5 of the 17 who left had joined less than a week before.");
  expect(leftEarlySentence({ leaves: 0, left_early: 0 })).toBeNull();
});

describe("members", () => {
  const member = (user_id: string, messages: number, voice_seconds = 0) => ({ user_id, messages, voice_seconds, reactions: 0, active_days: 1 });

  test("fall in three groups that together are everybody", () => {
    const rows = [{ active_days: 1, members: 5 }, { active_days: 2, members: 3 }, { active_days: 3, members: 1 }, { active_days: 10, members: 2 }];
    const { active, groups } = memberGroups(rows, 30);
    expect([active, ...groups.map(({ members }) => members)]).toEqual([11, 2, 4, 5]);
    expect(memberGroups(rows.slice(0, 3), 7).groups.map(({ when, members }) => [when, members])).toEqual([["3 days or more", 1], ["2 days", 3], ["1 day", 5]]);
  });

  test("are ranked by one number, without who has none of it", () => {
    expect(rankMembers([member("a", 1, 9), member("b", 5)], "messages").map(({ user_id }) => user_id)).toEqual(["b", "a"]);
    expect(rankMembers([member("a", 1, 9), member("b", 5)], "voice_seconds")).toHaveLength(1);
  });

  test("in words", () => {
    expect(activeSentence(50, 200)).toBe("50 members wrote, reacted or talked, out of 200. That is 1 in 4.");
    expect(activeSentence(0, 200)).toBeNull();
    const three = [member("a", 30), member("b", 20), member("c", 12)];
    expect(topThreeSentence(three, 100, 20)).toBe("The first three wrote 62% of all messages.");
    expect(topThreeSentence(three, 100, 5)).toBeNull();
  });

  test("a usual day only counts days on which they were counted one by one", () => {
    expect(usualActive([{ active_members: null }, { active_members: 4 }, { active_members: 8 }])).toBe(6);
    expect(usualActive([{ active_members: null }])).toBeNull();
  });
});

test("an emoji of a server is a picture, anything else is text", () => {
  expect(readEmoji("<a:wave:123>")).toEqual({ kind: "image", name: "wave", url: "https://cdn.discordapp.com/emojis/123.webp?size=48" });
  for (const text of ["👍", "<:x:1/../2>"]) expect(readEmoji(text)).toEqual({ kind: "text", text });
});
