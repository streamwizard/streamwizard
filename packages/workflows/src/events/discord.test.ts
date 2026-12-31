import { describe, expect, test } from "bun:test";
import { discordRulesAgreed } from "../catalog/discord-triggers";
import { eventJobId } from "../queues";
import { eventActor, eventMember, eventPerson } from "./person";
import { accountLinked, buttonClicked, commandUsed, memberJoined, memberLeft, pollEnded, pollResult, roleChanged, rulesAgreed, serverBoosted, voiceChanged } from "./discord";
import { POLL_TEXT_MAX } from "./discord-types";
import { COMMAND_TEXT_MAX } from "./envelope";
import { eventProvider, type NeutralEvent, NeutralEventSchema } from "./types";

const at = new Date("2026-12-24T20:00:30.000Z");
const e = { broadcasterId: "12345", server: { id: "100000000000000001", name: "Server" }, member: { id: "200000000000000002", name: "Mem" }, at };
const channel = { id: "300000000000000003", name: "general" };
const role = { id: "400000000000000004", name: "VIP" };
const user = { id: "777", login: "viewer", name: "Viewer" };

const later = (seconds: number) => ({ ...e, at: new Date(at.getTime() + seconds * 1000) });

const EVENTS: NeutralEvent[] = [
  commandUsed({ ...e, interactionId: "900000000000000001", channel, command: "vote", text: "Tetris" }),
  buttonClicked({ ...e, interactionId: "900000000000000002", channel, messageId: "500000000000000005", button: "join" }),
  memberJoined(e),
  memberLeft(e),
  rulesAgreed({ ...e, joinedAt: at }),
  serverBoosted(e),
  roleChanged({ ...e, role, change: "gained" }),
  roleChanged({ ...e, role, change: "lost" }),
  accountLinked({ ...e, user }),
];

describe("events from a Discord server", () => {
  test("each is a valid event for the streamer's own Twitch channel, with a job id of its own that BullMQ takes", () => {
    for (const event of EVENTS) {
      expect(NeutralEventSchema.parse(event)).toEqual(event);
      expect([event.provider, eventProvider(event.type), event.broadcasterId]).toEqual(["discord", "discord", "12345"]);
      expect(eventJobId(event)).toMatch(/^evt_discord_[^:]+$/);
    }
    expect(new Set(EVENTS.map(eventJobId)).size).toBe(EVENTS.length);
  });

  test("the same thing handed in twice has the same id, happening again a new one", () => {
    expect(memberJoined({ ...e }).id).toBe(memberJoined(e).id);
    expect(memberJoined(later(5)).id).not.toBe(memberJoined(e).id);
    expect(serverBoosted(later(5)).id).not.toBe(serverBoosted(e).id);
    // Two bots hear somebody leave a moment apart.
    expect(memberLeft(later(5)).id).toBe(memberLeft(e).id);
    expect(memberLeft(later(60)).id).not.toBe(memberLeft(e).id);
    expect(accountLinked({ ...later(5), user }).id).not.toBe(accountLinked({ ...e, user }).id);
  });

  test("somebody agrees to the rules once for each time they join", () => {
    const first = rulesAgreed({ ...e, joinedAt: at }).id;
    expect(rulesAgreed({ ...later(3600), joinedAt: at }).id).toBe(first);
    expect(rulesAgreed({ ...e, joinedAt: later(3600).at }).id).not.toBe(first);
  });

  test("the trigger doesn't promise that somebody agrees only once: an old event is forgotten", () => {
    expect(discordRulesAgreed.help).not.toMatch(/first time|again doesn't count/);
    expect(discordRulesAgreed.help).toContain("Agreeing again soon after doesn't count, but much later it can.");
  });

  test("a role that goes on and off starts a workflow at most once a minute each way", () => {
    const gained = (seconds: number, change: "gained" | "lost" = "gained") => roleChanged({ ...later(seconds), role, change }).id;
    expect(gained(20)).toBe(gained(0));
    expect(gained(40)).not.toBe(gained(0));
    expect(gained(0, "lost")).not.toBe(gained(0));
  });

  test("long names and texts are cut, so the event stays valid", () => {
    const long = commandUsed({ ...e, server: { ...e.server, name: "x".repeat(300) }, interactionId: "900000000000000001", channel, command: "vote", text: ` ${"y".repeat(5000)}` });
    expect(NeutralEventSchema.safeParse(long).success).toBe(true);
    expect(long.data.text.length).toBe(COMMAND_TEXT_MAX);
  });

  test("what the bot knew about the member goes along, and an event from before that is still valid", () => {
    const member = { ...e.member, roles: [{ id: role.id, name: "x".repeat(300) }], joinedAt: "2026-01-01T00:00:00.000Z", accountCreatedAt: "2020-01-01T00:00:00.000Z", isBoosting: true };
    const event = memberJoined({ ...e, member });
    expect(NeutralEventSchema.parse(event)).toEqual(event);
    expect(event.data.member).toEqual({ ...member, roles: [{ id: role.id, name: "x".repeat(100) }] });
    expect(NeutralEventSchema.parse(memberJoined(e)).data).toEqual({ server: e.server, member: e.member });
    const invite = { code: "abc123", name: "Instagram" };
    expect(NeutralEventSchema.parse(memberJoined({ ...e, invite })).data).toMatchObject({ invite });
    expect(memberJoined({ ...e, invite: null })).toEqual(memberJoined(e));
  });

  test("a member is never taken for a Twitch viewer; linking their accounts is the one event with both", () => {
    for (const event of EVENTS) {
      expect(eventMember(event)).toEqual(e.member);
      expect(eventActor(event)).toEqual(e.member);
      expect(eventPerson(event)).toEqual(event.type === "discord.account_linked" ? user : null);
    }
  });

  test("voice is one event a minute for each member, channel and direction", () => {
    const voice = { id: "600000000000000006", name: "Lounge" };
    const id = (over: Partial<Parameters<typeof voiceChanged>[0]> = {}) => eventJobId(voiceChanged({ ...e, voice, change: "joined", ...over }));
    expect(id({ at: new Date(at.getTime() + 20_000) })).toBe(id());
    const others = [id(), id({ change: "left" }), id({ voice: { ...voice, id: "600000000000000007" } }), id({ at: new Date(at.getTime() + 60_000) })];
    expect(new Set(others).size).toBe(4);
    expect(NeutralEventSchema.safeParse(voiceChanged({ ...e, voice, change: "left" })).success).toBe(true);
  });

  describe("a poll that ended", () => {
    const count = (...votes: number[]) => pollResult({ question: "Next game?", answers: votes.map((n, i) => ({ text: `Answer ${i + 1}`, votes: n })) });
    const ended = (result = count(1, 3), when = at) => pollEnded({ broadcasterId: e.broadcasterId, server: e.server, at: when, channel, messageId: "500000000000000005", result });

    test("has the winner with their share, and nobody's name", () => {
      const event = ended();
      expect(NeutralEventSchema.parse(event)).toEqual(event);
      expect(event.data).toEqual({ server: e.server, channel, messageId: "500000000000000005", question: "Next game?", winner: "Answer 2", winnerVotes: 3, winnerPercent: 75, totalVotes: 4, isTie: false });
      expect([eventMember(event), eventActor(event), eventPerson(event)]).toEqual([null, null, null]);
    });

    test("a tie is the first of the answers that tied; no votes is nobody, and no tie", () => {
      expect(count(1, 4, 4)).toMatchObject({ winner: "Answer 2", isTie: true, totalVotes: 9 });
      expect(ended(count(0, 0)).data).toMatchObject({ winner: "", winnerVotes: 0, winnerPercent: 0, totalVotes: 0, isTie: false });
    });

    test("is one event for each poll, and long texts are cut", () => {
      expect(eventJobId(ended())).toBe(eventJobId(ended(count(2, 3), later(3600).at)));
      const long = ended(pollResult({ question: "x".repeat(900), answers: [{ text: "y".repeat(900), votes: 1 }] }));
      expect(NeutralEventSchema.safeParse(long).success).toBe(true);
      expect(long.data.question.length).toBe(POLL_TEXT_MAX);
    });
  });
});
