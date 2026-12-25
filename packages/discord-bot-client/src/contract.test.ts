import { describe, expect, test } from "bun:test";
// Loaded without a stub for server-only, as the bot loads it.
import { BOT_REFUSAL_CODES, botRefusalSchema, routeIdSchema, SERVER_ROUTES, VIEWER_ROUTES } from "./contract";

const CHANNEL = "222222222222222222";

describe("what the bot takes", () => {
  test("a place to post is one Discord channel", () => {
    for (const { body } of [SERVER_ROUTES.publishMessage, SERVER_ROUTES.publishTicketPanel]) {
      expect(body.safeParse({ channelId: CHANNEL }).success).toBe(true);
      for (const bad of [null, {}, { channelId: null }, { channelId: "123" }, { channelId: `${CHANNEL}/../1` }, { channelId: 222222222222222222 }]) {
        expect(body.safeParse(bad).success).toBe(false);
      }
    }
  });

  test("the link message can also go nowhere, but only when that is said", () => {
    const { body } = SERVER_ROUTES.linkPanel;
    expect(body.safeParse({ channelId: null }).success).toBe(true);
    expect(body.safeParse({}).success).toBe(false);
  });

  test("a refresh needs nothing, and takes a short list of names", () => {
    const { body } = SERVER_ROUTES.refresh;
    expect(body.parse({})).toEqual({});
    expect(body.parse({ switchedOn: ["twitch_roles", "a_switch_from_a_newer_dashboard"] }).switchedOn).toHaveLength(2);
    expect(body.safeParse({ switchedOn: "invites" }).success).toBe(false);
    expect(body.safeParse({ switchedOn: Array.from({ length: 21 }, () => "invites") }).success).toBe(false);
    expect(body.safeParse({ switchedOn: ["x".repeat(41)] }).success).toBe(false);
  });

  test("a viewer is a Discord id, and a row one of our own ids", () => {
    expect(VIEWER_ROUTES.linked.body.safeParse({ discordUserId: "someone" }).success).toBe(false);
    expect(routeIdSchema.safeParse("aaaaaaaa-0000-0000-0000-000000000001").success).toBe(true);
    expect(routeIdSchema.safeParse("..").success).toBe(false);
  });

  test("a field that isn't in the contract is dropped", () => {
    expect(SERVER_ROUTES.publishMessage.body.parse({ channelId: CHANNEL, guildId: "1" })).toEqual({ channelId: CHANNEL });
    expect(SERVER_ROUTES.leave.body.parse({ guildId: "1" })).toEqual({});
  });
});

describe("what the bot answers", () => {
  test("a posted message says where every part of it is", () => {
    const { answer } = SERVER_ROUTES.publishMessage;
    expect(answer.safeParse({ ok: true, channelId: CHANNEL, messageIds: [CHANNEL] }).success).toBe(true);
    for (const bad of [{ ok: true }, { ok: true, channelId: CHANNEL, messageIds: [] }, { ok: false, channelId: CHANNEL, messageIds: [CHANNEL] }]) {
      expect(answer.safeParse(bad).success).toBe(false);
    }
  });

  test("a refusal has a sentence and a reason; without one of them it isn't a refusal", () => {
    for (const code of BOT_REFUSAL_CODES) expect(botRefusalSchema.parse({ error: "No.", code })).toEqual({ error: "No.", code });
    expect(botRefusalSchema.parse({ error: "No.", code: "from_a_newer_bot" }).code).toBe("other");
    for (const bad of [{ error: "Unauthorized" }, { code: "busy" }, { error: "", code: "busy" }, null, "No."]) {
      expect(botRefusalSchema.safeParse(bad).success).toBe(false);
    }
  });
});
