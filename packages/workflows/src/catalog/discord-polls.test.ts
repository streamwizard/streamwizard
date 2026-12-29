import { describe, expect, test } from "bun:test";
import { discordCreatePoll } from "./discord-polls";
import { listSteps } from "./registry";

const answer = (text: string, emoji = "") => ({ text, emoji });
const why = (config: object) =>
  discordCreatePoll.config
    .safeParse({ channelId: "123456789012345678", question: "Which game?", answers: [answer("Hades"), answer("Celeste")], ...config })
    .error?.issues.map((issue) => issue.path[0]) ?? [];

describe("a Discord poll", () => {
  test("keeps to Discord's limits, so a poll it refuses can't be saved", () => {
    expect(why({})).toEqual([]);
    expect(why({ answers: Array.from({ length: 10 }, (_, i) => answer(`Game ${i}`, "🎮")), hours: 768, multiple: true })).toEqual([]);
    expect(why({ answers: [answer("Only one")] })).toEqual(["answers"]);
    expect(why({ answers: Array.from({ length: 11 }, (_, i) => answer(`Game ${i}`)) })).toEqual(["answers"]);
    expect(why({ answers: [answer("a".repeat(55)), answer("b".repeat(56))] })).toEqual(["answers"]);
    expect(why({ answers: [answer("Hades"), answer(" ")] })).toEqual(["answers"]);
    expect(why({ answers: [answer("Hades", "fire"), answer("Celeste")] })).toEqual(["answers"]);
    for (const hours of [0, 769, 1.5]) expect([hours, why({ hours })]).toEqual([hours, ["hours"]]);
    expect(why({ question: " " })).toEqual(["question"]);
  });

  test("a value in the question doesn't count for its length, the text around it does", () => {
    expect(why({ question: `${"a".repeat(300)}{{ event.from.name }}` })).toEqual([]);
    expect(why({ question: "a".repeat(301) })).toEqual(["question"]);
  });

  test("no Discord poll step can be taken for one of Twitch", () => {
    const polls = listSteps({ kind: "action" }).filter((step) => /poll/i.test(step.label));
    expect(polls.length).toBeGreaterThanOrEqual(4);
    for (const step of polls) expect([step.type, step.label.includes("Discord")]).toEqual([step.type, step.provider === "discord"]);
  });
});
