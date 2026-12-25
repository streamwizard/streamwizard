import { expect, test } from "bun:test";
import { breakMentions } from "./mentions";

/** What Discord reads as a ping. */
const PING = /@everyone|@here|<@[!&]?\d+>/i;
/** How it looks to a reader: a zero-width space doesn't show. */
const seen = (text: string) => text.replaceAll("\u200b", "");

const texts = [
  "@everyone",
  "@here",
  "@EVERYONE @Here",
  "<@123>",
  "<@!123>",
  "<@&123>",
  "Hi @everyone, <@123> and <@&456>!",
  "mail@everyone.com",
  "@@everyone@here",
  "<<@123>>",
  "<@everyone>",
  "`@everyone` ||@here|| [<@1>](https://example.com)",
  "line\n@everyone\n<@1>",
];

test.each(texts)("%p doesn't ping and still reads the same", (text) => {
  expect(text).toMatch(PING);
  const broken = breakMentions(text);
  expect(broken).not.toMatch(PING);
  expect(seen(broken)).toBe(text);
});

test.each(texts)("%p: a second time changes nothing", (text) => {
  expect(breakMentions(breakMentions(text))).toBe(breakMentions(text));
});

test.each(["\0", "\u0007", "\u200e", "\ufeff", "\ud800"])("doesn't ping after Discord takes out %j", (unseen) => {
  for (const text of [`@${unseen}everyone`, `@every${unseen}one`, `@h${unseen}ere`, `<${unseen}@123>`, `<@${unseen}123>`]) {
    expect(text.replaceAll(unseen, "")).toMatch(PING);
    const broken = breakMentions(text);
    expect(broken.replaceAll(unseen, "")).not.toMatch(PING);
    expect(breakMentions(broken)).toBe(broken);
  }
});

test("leaves other text alone, a channel link and a custom emoji included", () => {
  const text = "Watch <#123> <:hype:456> 5 < 6 @streamer hello@example.com";
  expect(breakMentions(text)).toBe(text);
  expect(breakMentions("")).toBe("");
});
