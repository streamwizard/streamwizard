import { describe, expect, test } from "bun:test";
import { buildMessage, discordText } from "./message";

const embed = {
  title: "",
  url: "",
  description: "",
  color: "#9146ff",
  authorName: "",
  authorIconUrl: "",
  thumbnailUrl: "",
  imageUrl: "",
  footer: "",
  timestamp: false,
  fields: [],
};
const scope = (event: Record<string, unknown>) => ({ event, steps: {} });
const pings = /@(everyone|here)|<@/;

describe("text for Discord", () => {
  test("nothing in it pings: not what the streamer typed, not a value, not two values together", () => {
    for (const [template, event] of [
      ["Hey @everyone and @here", {}],
      ["{{ event.a }}", { a: "@everyone <@&400000000000000001> <@200000000000000003>" }],
      ["@{{ event.a }}", { a: "everyone" }],
      ["<{{ event.a }}", { a: "@200000000000000003>" }],
      ["{{ event.a }}{{ event.b }}", { a: "@every", b: "one" }],
    ] as const) {
      const text = discordText(template, scope(event), 2000);
      expect(text).not.toMatch(pings);
      expect(text.length).toBeGreaterThan(3);
    }
  });

  test("still fits after the mentions in it are broken up", () => {
    const text = discordText("@here ".repeat(400), scope({}), 2000);
    expect(text.length).toBeLessThanOrEqual(2000);
    expect(text).not.toMatch(pings);
  });
});

describe("a step's message", () => {
  const config = { text: "Hi {{ event.name }}", embed: null, buttons: [] };

  test("our own ping is a line of its own above the text, inside the limit", () => {
    expect(buildMessage(config, scope({ name: "Sam" }), { test: false, line: "@everyone" })?.content).toBe("@everyone\nHi Sam");
    const long = buildMessage({ ...config, text: "x".repeat(2000) }, scope({}), { test: false, line: "@everyone" });
    expect(long?.content).toHaveLength(2000);
  });

  test("a test run says so, also when there is only an embed", () => {
    expect(buildMessage(config, scope({ name: "Sam" }), { test: true })?.content).toBe("[test] Hi Sam");
    expect(buildMessage({ ...config, text: "", embed: { ...embed, title: "Live" } }, scope({}), { test: true })).toMatchObject({ content: "[test]", embeds: [{ title: "Live" }] });
  });

  test("nothing left to say is no message, a test tag and a ping included", () => {
    expect(buildMessage({ ...config, text: "{{ event.name }}" }, scope({ name: "" }), { test: true, line: "@everyone" })).toBeNull();
  });

  test("an embed keeps its links whole and breaks up the rest", () => {
    const built = buildMessage(
      { text: "", embed: { ...embed, title: "@here {{ event.name }}", url: "https://www.tiktok.com/@heretic" }, buttons: [] },
      scope({ name: "Sam" }),
      { test: false },
    );
    expect(built?.embeds[0]?.url).toBe("https://www.tiktok.com/@heretic");
    expect(built?.embeds[0]?.title).not.toMatch(pings);
  });

  test("buttons carry their name, and fall back on it when their text turns out empty", () => {
    const built = buildMessage(
      {
        ...config,
        buttons: [
          { id: "a1", label: "Vote {{ event.name }}", name: "Vote yes", style: "success" },
          { id: "b2", label: "{{ event.none }}", name: "Vote no", style: "danger" },
        ],
      },
      scope({ name: "Sam", none: "" }),
      { test: false },
    );
    expect(built?.components).toEqual([
      {
        type: 1,
        components: [
          { type: 2, style: 3, label: "Vote Sam", custom_id: "wf:a1:Vote yes" },
          { type: 2, style: 4, label: "Vote no", custom_id: "wf:b2:Vote no" },
        ],
      },
    ]);
  });
});
