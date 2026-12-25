import { describe, expect, test } from "bun:test";
import { discordCreateForumPost } from "./discord-messages";
import { DiscordButtonsSchema, DiscordIdOrValueSchema, DiscordPingSchema, readPing, sameButton } from "./discord-fields";

const ID = "123456789012345678";
const button = (id: string, over: Record<string, unknown> = {}) => ({ id, label: "Join", name: "join", ...over });

test("a ping is nobody, everyone, here, one role or one member, and nothing else", () => {
  expect(readPing("")).toEqual({ kind: "nobody" });
  expect(readPing("everyone")).toEqual({ kind: "everyone" });
  expect(readPing("here")).toEqual({ kind: "here" });
  expect(readPing(ID)).toEqual({ kind: "role", roleId: ID });
  expect(readPing("{{ event.member.id }}")).toEqual({ kind: "member", value: "{{ event.member.id }}" });
  for (const text of ["@everyone", `<@&${ID}>`, "{{ event.member.id }} {{ event.server.id }}", "hi {{ event.member.id }}"]) {
    expect([text, readPing(text)]).toEqual([text, null]);
    expect(DiscordPingSchema.safeParse(text).success).toBe(false);
  }
  expect(DiscordPingSchema.parse(undefined)).toBe("");
});

test("a channel or person is an id or one value, not a text around them", () => {
  for (const value of [ID, "{{ event.channel.id }}", "{{steps.n2.threadId}}"]) expect(DiscordIdOrValueSchema.safeParse(value).success).toBe(true);
  for (const value of ["", "general", "12345", `${ID}{{ event.channel.id }}`, '{{ event.channel.id | "x" }}']) expect([value, DiscordIdOrValueSchema.safeParse(value).success]).toEqual([value, false]);
});

test("a forum is picked, never a value, and a post has five tags at most", () => {
  const post = (config: object) => discordCreateForumPost.config.safeParse({ channelId: ID, title: "Live", text: "Hi", ...config }).success;
  expect(post({})).toBe(true);
  expect(post({ channelId: "{{ event.channel.id }}" })).toBe(false);
  expect(post({ tagIds: Array<string>(5).fill(ID) })).toBe(true);
  expect(post({ tagIds: Array<string>(6).fill(ID) })).toBe(false);
  expect(post({ tagIds: ["Live"] })).toBe(false);
  expect(post({ title: " " })).toBe(false);
  expect(post({ text: "" })).toBe(false);
});

describe("buttons", () => {
  test("five at most, each with an id of its own, a text and a name", () => {
    const five = ["a", "b", "c", "d", "e"].map((id) => button(id));
    expect(DiscordButtonsSchema.safeParse(five).success).toBe(true);
    expect(DiscordButtonsSchema.safeParse([...five, button("f")]).success).toBe(false);
    expect(DiscordButtonsSchema.safeParse([button("a"), button("a")]).success).toBe(false);
    for (const wrong of [{ label: " " }, { name: "" }, { name: "a\nb" }, { name: "x".repeat(33) }, { id: "a:b" }]) {
      expect([wrong, DiscordButtonsSchema.safeParse([button("a", wrong)]).success]).toEqual([wrong, false]);
    }
  });

  test("a name is the same with other capitals or spaces around it", () => {
    expect(sameButton("Join ", "join")).toBe(true);
    expect(sameButton("join", "joined")).toBe(false);
  });
});
