import { describe, expect, test } from "bun:test";
import { type BuiltMessage, createMessage } from "@repo/discord-message";
import { copyName, MESSAGE_NAME_MAX, messageIssues, messageStatus, messageVariables, roleButtons } from "./design";
import { channelUrlOf, MESSAGE_PARTS, PLACEHOLDER_CHANNEL, STARTING_POINTS, startMessage } from "./starting-points";

const codes = (message: BuiltMessage) => [...new Set(messageIssues(message).map(({ code }) => code))];

describe("starting points", () => {
  test("can be posted right away, except that a role is theirs to pick", () => {
    const found = STARTING_POINTS.map(({ id }) => [id, codes(startMessage(id, channelUrlOf("Streamer_1")).message)]);
    expect(found).toEqual([
      ["rules", []],
      ["links", []],
      ["roles", ["button_incomplete"]],
      ["announcement", []],
      ["blank", []],
    ]);
  });

  test("and what can be added say nothing about StreamWizard", () => {
    const all = [...STARTING_POINTS.map(({ id }) => startMessage(id, PLACEHOLDER_CHANNEL)), ...MESSAGE_PARTS.map(({ draft }) => createMessage([draft]))];
    expect(JSON.stringify(all)).not.toMatch(/streamwizard/i);
  });

  test("link to their own channel when its name fits in an address", () => {
    expect(channelUrlOf("Streamer_1")).toBe("https://twitch.tv/streamer_1");
    expect(channelUrlOf("名前")).toBe(PLACEHOLDER_CHANNEL);
    expect(channelUrlOf(null)).toBe(PLACEHOLDER_CHANNEL);
    expect(JSON.stringify(startMessage("links", "https://twitch.tv/streamer_1").message)).toContain("https://twitch.tv/streamer_1");
  });
});

test("a message can use what the bot fills in, and nothing else", () => {
  const say = (description: string) => createMessage([{ type: "embed", title: "", description, color: 0, fields: [], footer: "" }]);
  const known = messageVariables({ serverName: "Server", streamerName: "Streamer" }).map(({ key }) => `[${key}]`);
  expect(known).toEqual(["[server.name]", "[server.member_count]", "[streamer.name]", "[streamer.url]"]);
  expect(codes(say(known.join(" ")))).toEqual([]);
  expect(codes(say("[member.name]"))).toEqual(["unknown_variable"]);
  expect(codes(createMessage([]))).toEqual(["no_elements"]);
});

test("role buttons without a role yet aren't counted", () => {
  const button = (roleId: string) => ({ kind: "role" as const, label: " Events ", roleId, style: "primary" as const });
  expect(roleButtons(createMessage([{ type: "buttons", buttons: [button(""), button("500000000000000031")] }]))).toEqual([
    { label: "Events", roleId: "500000000000000031" },
  ]);
  expect(roleButtons(null)).toEqual([]);
});

test("the status compares what is saved with what is in Discord", () => {
  const { message } = startMessage("rules", PLACEHOLDER_CHANNEL);
  const row = { draft: message, draft_channel_id: "1", published: message, channel_id: "1", message_ids: ["9"] };
  expect(messageStatus({ ...row, published: null, channel_id: null, message_ids: [] })).toBe("draft");
  expect(messageStatus({ ...row, published: null })).toBe("partly");
  expect(messageStatus(row)).toBe("posted");
  expect(messageStatus({ ...row, draft_channel_id: "2" })).toBe("changed");
  expect(messageStatus({ ...row, draft: startMessage("rules", PLACEHOLDER_CHANNEL).message })).toBe("changed");
});

test("a copy's name fits", () => {
  expect(copyName("Rules")).toBe("Copy of Rules");
  expect(copyName("x".repeat(MESSAGE_NAME_MAX))).toHaveLength(MESSAGE_NAME_MAX);
});
