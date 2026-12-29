import { describe, expect, test } from "bun:test";
import { type BuiltMessage, type ButtonDraft, createMessage, type ElementDraft, parseBuiltMessage, validateMessage, WELCOME_VARIABLES } from "@repo/discord-message";
import { validateWelcome } from "@repo/discord-message/welcome";
import { discordWelcomeSchema } from "@/schemas/discord/welcome";
import { DEFAULT_WELCOME, longNameIssues, nameGoesAbove, pingsNewMember, savedWelcome, WELCOME_MAX_ELEMENTS, WELCOME_PRESETS, WUMPUS, welcomePictures, welcomeVariables, withPing } from "./message";

const LONG_SERVER = "A".repeat(100);
const embed = (changed: Partial<Extract<ElementDraft, { type: "embed" }>> = {}): ElementDraft => ({
  type: "embed",
  title: "",
  description: "",
  color: 0,
  fields: [],
  footer: "",
  ...changed,
});
const message = (...drafts: ElementDraft[]): BuiltMessage => createMessage(drafts);

describe("the message we start with", () => {
  test("can be sent as it is, also in a server with a very long name", () => {
    expect(validateMessage(DEFAULT_WELCOME, { maxElements: WELCOME_MAX_ELEMENTS, allowedVariables: welcomeVariables("x").map(({ key }) => key) })).toEqual([]);
    expect(validateWelcome(DEFAULT_WELCOME, LONG_SERVER)).toEqual([]);
    expect(pingsNewMember(DEFAULT_WELCOME)).toBe(true);
  });

  test("is in the order a saved one has, so putting it back doesn't count as a change", () => {
    expect(JSON.stringify(parseBuiltMessage(DEFAULT_WELCOME))).toBe(JSON.stringify(DEFAULT_WELCOME));
  });

  test("shows until something else is saved, and never instead of what is", () => {
    const own = message(embed({ description: "Hi" }));
    expect(savedWelcome(null)).toBe(DEFAULT_WELCOME);
    expect(savedWelcome({ version: 99 })).toBe(DEFAULT_WELCOME);
    expect(savedWelcome(JSON.parse(JSON.stringify(own)))).toEqual(own);
  });
});

test("a server without an icon hears why it can't be picked", () => {
  const icon = (url: string | null) => welcomePictures(url).find(({ key }) => key === "server");
  expect(icon(null)).toMatchObject({ url: undefined, missing: expect.stringContaining("doesn't have an icon") });
  expect(icon("https://cdn.example/i.webp")).toMatchObject({ url: "https://cdn.example/i.webp", missing: undefined });
});

test("the preview shows the member we know, and Wumpus otherwise", () => {
  const samples = (...args: Parameters<typeof welcomeVariables>) => Object.fromEntries(welcomeVariables(...args).map(({ key, sample }) => [key, sample]));
  const mia = { ...WUMPUS, userName: "Mia", accountName: "mia_plays", accountCreated: Date.UTC(2016, 3, 30), avatarUrl: "https://cdn.example/mia.png" };
  expect(samples("Tavern", mia)).toMatchObject({ user: "@Mia", name: "Mia", username: "mia_plays", account_created: "30 April 2016", server: "Tavern" });
  expect(welcomeVariables("Tavern", mia).find(({ key }) => key === "user")?.plainSample).toBe("Mia");
  expect(welcomePictures(null, mia)[0]?.url).toBe(mia.avatarUrl);
  expect(welcomeVariables("Wumpus Wizards")).toEqual(WELCOME_VARIABLES);
});

describe("the ping", () => {
  test("is only where Discord shows a mention", () => {
    expect(pingsNewMember(message(embed({ title: "Hi {user}", footer: "{user}" })))).toBe(false);
    expect(pingsNewMember(message(embed({ description: "Hi {user}" })))).toBe(true);
    expect(pingsNewMember(message(embed({ description: "Hi {server}" })))).toBe(false);
  });

  test("needs the name above the message only when a card is the first to name them", () => {
    const card = embed({ description: "Hi {user}" });
    const foldout: ElementDraft = { type: "foldout", items: [{ label: "Rules", description: "", text: "Read this, {user}", expanded: false }] };
    expect(nameGoesAbove(message(embed({ title: "{user}" }), card))).toBe(true);
    expect(nameGoesAbove(message(card, foldout))).toBe(true);
    expect(nameGoesAbove(message(foldout, card))).toBe(false);
    expect(nameGoesAbove(message(embed({ title: "{user}" })))).toBe(false);
  });

  test("goes in front of the text of the first embed", () => {
    const pinged = withPing(message(embed({ description: "Hello" }), embed({ description: "Rules" })));
    expect(pinged.elements).toMatchObject([{ description: "{user} Hello" }, { description: "Rules" }]);
    expect(pingsNewMember(withPing(message(embed({ title: "Hi" }))))).toBe(true);
    const withoutEmbed = message();
    expect(withPing(withoutEmbed)).toBe(withoutEmbed);
  });
});

test("the long-name problems only show when the builder has nothing to mark itself", () => {
  const title = "{server}".repeat(4);
  const tooLong = message(embed({ title, description: "Hi" }));
  expect(longNameIssues(tooLong, LONG_SERVER).map((issue) => issue.message).join()).toContain("long name");
  expect(longNameIssues(tooLong, "Cozy")).toEqual([]);
  expect(longNameIssues(message(embed({ title }), embed()), LONG_SERVER)).toEqual([]);
});

test("the preview shows this server's name", () => {
  expect(welcomeVariables("Cozy corner").find(({ key }) => key === "server")?.sample).toBe("Cozy corner");
});

describe("what a welcome message may hold", () => {
  const GUILD = "500000000000000021";
  const passes = (value: BuiltMessage) => discordWelcomeSchema.safeParse({ guildId: GUILD, channelId: null, message: value, texts: [] }).success;

  test("everything in the menu, but not more parts than fit", () => {
    for (const { draft } of WELCOME_PRESETS) expect([draft.type, passes(message(draft))]).toEqual([draft.type, true]);
    // Another feature's variable would go out as typed.
    for (const { draft } of WELCOME_PRESETS) expect(validateWelcome(message(draft), "Cozy").filter(({ code }) => code === "unknown_variable")).toEqual([]);
    const many = (count: number) => message(...Array.from({ length: count }, () => embed({ description: "Hi" })));
    expect([passes(many(WELCOME_MAX_ELEMENTS)), passes(many(WELCOME_MAX_ELEMENTS + 1))]).toEqual([true, false]);
  });

  test("no buttons that do something", () => {
    const rules: ButtonDraft = { kind: "link", label: "Rules", url: "https://example.com" };
    const ticket: ButtonDraft = { kind: "action", label: "Ticket", action: "ticket_bug", style: "primary" };
    expect(passes(message({ type: "buttons", buttons: [rules] }))).toBe(true);
    expect(passes(message({ type: "buttons", buttons: [rules, ticket] }))).toBe(false);
    expect(passes(message({ type: "roles", placeholder: "", onlyOne: false, roles: [] }))).toBe(false);
  });
});
