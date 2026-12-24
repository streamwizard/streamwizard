import { describe, expect, test } from "bun:test";
import { createMessage } from "@repo/discord-message";
import { discordEmojiSchema, emojiForDisplay } from "@/lib/discord/emoji";
import { exampleChannelName } from "@/lib/discord/voice/name-example";
import { fromTemplate, statName, toTemplate } from "@/lib/discord/voice/stat-text";
import { designProblem, FIRST_PANEL, panelText, readDesign, toDesign } from "./panel";
import { fromSubjectDraft, NEW_SUBJECT, toSubjectDraft } from "./subject-form";

describe("a panel's design", () => {
  test("the first one can be posted as it is", () => {
    const design = toDesign(FIRST_PANEL, null);
    expect(designProblem(design)).toBeNull();
    expect(readDesign(design)).toEqual(design);
    expect(panelText(design)).toEqual(FIRST_PANEL);
  });

  test("a new text leaves the rest of the message alone", () => {
    const image = { type: "banner" as const, text: "Welcome", image: null };
    const saved = toDesign(FIRST_PANEL, null);
    const more = createMessage([image, { type: "embed", title: "Old", description: "Old", color: 1, fields: [{ name: "Open", value: "Always", inline: true }], footer: "Mods" }]);
    const changed = toDesign({ ...FIRST_PANEL, title: "New" }, { ...saved, buttonStyle: "danger", message: more });
    expect(changed.buttonStyle).toBe("danger");
    expect(changed.message.elements[0]).toEqual(more.elements[0]!);
    expect(changed.message.elements[1]).toMatchObject({ title: "New", color: 1, footer: "Mods", fields: [{ name: "Open" }] });
  });

  test("one that can't be read is null, never somebody else's panel", () => {
    expect(readDesign({ message: "?" })).toBeNull();
    expect(readDesign(null)).toBeNull();
  });
});

test("an emoji is one emoji: Discord refuses a message over anything else", () => {
  for (const emoji of ["🎫", "🇳🇱", "👍🏽", "👨‍👩‍👧", "1️⃣", "❓", "<:wave:500000000000000001>", "<a:wave:500000000000000001>"]) {
    expect([emoji, discordEmojiSchema.safeParse(emoji).data]).toEqual([emoji, emoji]);
  }
  for (const text of ["hi", "🎫🎫", "1", "#", "→", "a\u20e3", "👍\u0301", "👍\u200d", ":ticket:", "<:wave:1>"]) expect([text, discordEmojiSchema.safeParse(text).success]).toEqual([text, false]);
  expect(discordEmojiSchema.parse(" ")).toBeNull();
  expect(emojiForDisplay("<:wave:500000000000000001>")).toBe(":wave:");
  expect(emojiForDisplay("🎫")).toBe("🎫");
});

test("the choices of a list are lines while they are typed", () => {
  const list = { type: "list" as const, label: "Which one?", hint: "", required: true, choices: " Yes \n\nNo" };
  const saved = fromSubjectDraft({ ...NEW_SUBJECT, questions: [list, { ...list, type: "short" }] });
  expect(saved.questions.map(({ choices }) => choices)).toEqual([["Yes", "No"], []]);
  expect(toSubjectDraft(saved).questions[0]?.choices).toBe("Yes\nNo");
});

test("a statistics text goes to the database and back as it was typed", () => {
  for (const text of [{ before: "Members: ", after: "" }, { before: "", after: " fans" }]) expect(fromTemplate(toTemplate(text))).toEqual(text);
  expect(statName({ before: "Members: ", after: "" }, "1,204")).toBe("Members: 1,204");
});

test("the example of a channel name fills in what the bot fills in", () => {
  expect(exampleChannelName("{ Username }'s room")).toBe("wumpus's room");
  expect(exampleChannelName("{displayname} {game}")).toBe("Wumpus {game}");
});
