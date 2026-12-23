import { describe, expect, test } from "bun:test";
import { slugify } from "@repo/cms";
import { addedText, curlQuotes } from "./curly-quotes";

/** Types a text one key at a time, after `before`, and gives back what is there then. */
function typed(text: string, before = ""): string {
  let all = before;
  for (const key of text) all = curled(all, key);
  return all;
}
/** Puts `added` after `before` in one go. */
function curled(before: string, added: string): string {
  const chars = (before + added).split("");
  for (const { at, char } of curlQuotes(chars.join(""), before.length)) chars[at] = char;
  return chars.join("");
}

test.each([
  ["at the start and the end", `"Hi there"`, "“Hi there”"],
  ["in a sentence", `She said "hi" and left.`, "She said “hi” and left."],
  ["single ones", `the 'best' clip`, "the ‘best’ clip"],
  ["one inside the other", `"He said 'hi'"`, "“He said ‘hi’”"],
  ["one inside the other, at the start", `"'Hi' is short"`, "“‘Hi’ is short”"],
  ["next to brackets", `("Hi") ["Hi"] {"Hi"}`, "(“Hi”) [“Hi”] {“Hi”}"],
  ["next to punctuation", `"Hi," she said. "Why?" "No..." "Hi!"`, "“Hi,” she said. “Why?” “No...” “Hi!”"],
  ["after a dash or a slash", `"on"/"off" and "a"-"b"`, "“on”/“off” and “a”-“b”"],
  ["closing after a dash", `"wait-"`, "“wait-”"],
  ["after a colon", `called:"Just Chatting"`, "called:“Just Chatting”"],
  ["with nothing in them", `"" and ''`, "“” and ‘’"],
  ["around Markdown that isn't formatting yet", `**"Hi"**`, "**“Hi”**"],
  ["on a new line", `one\n"two"`, "one\n“two”"],
  ["after a letter with an accent", `"café"`, "“café”"],
  ["after an emoji", `"nice 🎉"`, "“nice 🎉”"],
])("quotes %s", (_where, text, result) => expect(typed(text)).toBe(result));

test.each([
  ["in a word", `don't, it's, streamers' clips`, "don’t, it’s, streamers’ clips"],
  ["of a decade", `the '90s and ('80s)`, "the ’90s and (’80s)"],
  ["of a shortened word", `get 'em, 'til then. 'Twas 'cause of lag`, "get ’em, ’til then. ’Twas ’cause of lag"],
  ["but not of a longer one", `'emotes' and 'tilted'`, "‘emotes’ and ‘tilted’"],
  ["after a number", `OBS 30's settings`, "OBS 30’s settings"],
  ["inside quotes", `"don't"`, "“don’t”"],
])("an apostrophe %s", (_where, text, result) => expect(typed(text)).toBe(result));

test.each([
  ["inches", `a 27" monitor`],
  ["inches with a point", `15.6"`],
  ["feet", `6' tall`],
  ["feet and inches", `5'10" and 5' 10"`],
  ["a line that is a command", `!addcom !discord "Join us, don't lurk"`],
  ["a line that starts with a slash", `/announce "We're live"`],
  ["what a command in a sentence gets", `Type !title "Don't panic at 'the' disco"`],
  ["the same in brackets", `(type /me "waves")`],
  ["a command itself", `Try !what's`],
  ["code that isn't closed yet", "Use `print(\"it's\")"],
  ["the address of a Markdown link", `[text](https://a.test/it's"x`],
  ["a web address", `See https://a.test/it's`],
])("%s stays straight", (_what, text) => expect(typed(text)).toBe(text));

test("only the quotes of the command stay straight", () => {
  expect(typed(`"Hi" and !title "My stream" don't "Hi"`)).toBe(`“Hi” and !title "My stream" don’t “Hi”`);
  expect(typed(`!so "them"\nThen say "hi"`)).toBe(`!so "them"\nThen say “hi”`);
  expect(typed(`Try !lurk, "lurking" or !so. 'Hi'`)).toBe("Try !lurk, “lurking” or !so. ‘Hi’");
  expect(typed("The streamer's `x` isn't")).toBe("The streamer’s `x` isn’t");
});

test("these are no commands", () => {
  expect(typed(`Wow! "Hi" and/or "hi" ! "hi" 1/2 "hi"`)).toBe("Wow! “Hi” and/or “hi” ! “hi” 1/2 “hi”");
});

test("a quote around a command, an address or a number closes", () => {
  expect(typed(`"type !lurk" "go to https://a.test" "OBS 30" 'OBS 30'`)).toBe(
    "“type !lurk” “go to https://a.test” “OBS 30” ‘OBS 30’",
  );
  expect(typed(`"he is 5'10" tall"`)).toBe(`“he is 5'10" tall”`);
});

test("someone who makes the first quote straight again gets a straight one at the end", () => {
  expect(typed(`hello" and "bye"`, `He said "`)).toBe(`He said "hello" and “bye”`);
});

test("only what is typed changes", () => {
  expect(typed(` "new"`, `An "old" text, isn't it`)).toBe(`An "old" text, isn't it “new”`);
  expect(typed("s and more. ", `don't use 'em`)).toBe("don't use 'ems and more. ");
});

test("a word that comes in one piece", () => {
  expect(curled("I ", "don't")).toBe("I don’t");
  expect(curled("", `"It's the '90s," he said`)).toBe("“It’s the ’90s,” he said");
});

test("long dashes and dots stay what they are", () => {
  expect(typed("a -- b --- c ... (c) ->")).toBe("a -- b --- c ... (c) ->");
});

test("a curly quote makes the same address as a straight one", () => {
  for (const text of [`Why it doesn't work`, `The "best" settings`, `Back to the '90s`])
    expect(slugify(typed(text))).toBe(slugify(text));
});

describe("addedText", () => {
  const added = (before: string, after: string) => {
    const { from, to } = addedText(before, after);
    return after.slice(from, to);
  };
  test("is what is new, wherever it is", () => {
    expect(added("a b", "a don't b")).toBe("don't ");
    expect(added("", "'t")).toBe("'t");
    expect(added("it's", "it's'")).toBe("'");
    expect(added("it's", "it's")).toBe("");
    expect(added("it's", "it")).toBe("");
  });
});
