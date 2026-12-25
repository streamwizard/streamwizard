import { describe, expect, test } from "bun:test";
import { BuiltMessageError } from "@/lib/built-message";
import { buttons, design, embed, linkButton } from "@/test/fake-messages";
import { fillMessage, type MessageFacts } from "./fill-message";

const facts = (patch: Partial<MessageFacts> = {}): MessageFacts => ({ serverName: "The_Den", memberCount: 1234, streamer: { name: "Some_Streamer" }, ...patch });

const fillText = (text: string, patch?: Partial<MessageFacts>) => {
  const [element] = fillMessage(design(embed("e", text)), facts(patch)).elements;
  return element?.type === "embed" ? element.description : null;
};

const issuesOf = (work: () => unknown) => {
  try {
    work();
    return [];
  } catch (error) {
    if (error instanceof BuiltMessageError) return error.issues;
    throw error;
  }
};

describe("the variables of a streamer's message", () => {
  test("are about their server and their Twitch channel", () => {
    expect(fillText("[server.name] has [server.member_count] members")).toBe("The\\_Den has 1,234 members");
    expect(fillText("[streamer.name] is at [streamer.url]")).toBe("Some\\_Streamer is at https://twitch.tv/some_streamer");
  });

  test("stay as typed when there is no such one", () => {
    expect(fillText("[link](https://example.com) [user.name] {server}")).toBe("[link](https://example.com) [user.name] {server}");
  });

  test("don't show backslashes in a button, which has no formatting", () => {
    const [row] = fillMessage(design(buttons({ ...linkButton, label: "[server.name]" })), facts()).elements;
    expect(row).toMatchObject({ buttons: [{ label: "The_Den" }] });
  });

  test("need a Twitch channel when they are about one", () => {
    const issues = issuesOf(() => fillText("[streamer.name]", { streamer: null }));
    expect(issues.map((issue) => issue.elementId)).toEqual(["e"]);
    expect(issues[0]?.message).toContain("[streamer.name]");
    expect(fillText("[server.name]", { streamer: null })).toBe("The\\_Den");
  });

  test("have no address for a name that isn't one", () => {
    expect(fillText("[streamer.name]", { streamer: { name: "配信者" } })).toBe("配信者");
    expect(issuesOf(() => fillText("[streamer.url]", { streamer: { name: "配信者" } }))[0]?.message).toContain("[streamer.url]");
  });
});

test("nothing in a message can ping, not even the name of a server", () => {
  expect(fillText("@everyone", {})).not.toContain("@everyone");
  expect(fillText("[server.name]", { serverName: "@here" })).not.toContain("@here");
});

test("a button of StreamWizard's own server is refused by name", () => {
  const issues = issuesOf(() =>
    fillMessage(design(embed("e", "Hi"), buttons(linkButton, { id: "b2", kind: "action", action: "link_account", label: "Check link", style: "primary" })), facts()),
  );
  expect(issues).toHaveLength(1);
  expect(issues[0]).toMatchObject({ elementId: "row" });
  expect(issues[0]?.message).toContain('"Check link"');
});
