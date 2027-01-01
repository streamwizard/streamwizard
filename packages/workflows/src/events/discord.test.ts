import { describe, expect, test } from "bun:test";
import { eventJobId } from "../queues";
import { eventActor, eventMember, eventPerson } from "./person";
import { accountLinked, buttonClicked, commandUsed, memberBirthday, memberJoined, memberLeft, roleChanged, rulesAgreed, serverBoosted } from "./discord";
import { COMMAND_TEXT_MAX, eventProvider, type NeutralEvent, NeutralEventSchema } from "./types";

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
  memberBirthday({ ...e, user, year: 2027 }),
  memberBirthday({ ...e, member: { id: "200000000000000009", name: "Mem" }, user: null, year: 2027 }),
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

  test("a birthday is once a year, whatever moment it is handed in", () => {
    const id = (year: number, seconds = 0) => memberBirthday({ ...later(seconds), user: null, year }).id;
    expect(id(2027, 600)).toBe(id(2027));
    expect(id(2028)).not.toBe(id(2027));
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
  });

  test("a member is never taken for a Twitch viewer; both accounts are only in an event about a link they made", () => {
    for (const event of EVENTS) {
      const member = "member" in event.data ? event.data.member : null;
      expect(member).not.toBeNull();
      expect(eventMember(event)).toEqual(member);
      expect(eventActor(event)).toEqual(member);
      expect(eventPerson(event)).toEqual("user" in event.data ? event.data.user : null);
    }
  });
});
