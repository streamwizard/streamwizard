import { describe, expect, test } from "bun:test";
import type { CmsMentionOption } from "@/types/cms";
import { matchAdmins, mentionQuery, mentionedIn } from "./mentions";

const admin = (name: string, problem: CmsMentionOption["problem"] = null): CmsMentionOption => ({
  id: `id:${name}`,
  name,
  avatarUrl: null,
  problem,
});

describe("mentionedIn", () => {
  const admins = [admin("lee"), admin("lee_b"), admin("Ann"), admin("Ann Marie"), admin("Pat O'Neil (he/him)")];
  const found = (body: string) => mentionedIn(body, admins).map((id) => id.slice(3));

  test("finds whole names, wherever they are and however they're cased", () => {
    expect(found("@lee can you look?")).toEqual(["lee"]);
    expect(found("Thanks (@LEE), and @ann.")).toEqual(["lee", "Ann"]);
    expect(found("First line\n@lee_b\n@lee @lee")).toEqual(["lee_b", "lee"]);
  });

  test("the longest name wins", () => {
    expect(found("@Ann Marie knows")).toEqual(["Ann Marie"]);
    expect(found("@Ann Mariette knows")).toEqual(["Ann"]);
  });

  test("a name with punctuation is only text", () => {
    expect(found("Ask @Pat O'Neil (he/him) about it")).toEqual(["Pat O'Neil (he/him)"]);
  });

  test("not part of an address or a longer name", () => {
    expect(found("mail me@lee.com, @leeann, @lee-ann, @@lee, lee")).toEqual([]);
  });

  test("Discord's own ways to notify mean nothing here", () => {
    expect(found("@everyone @here <@123456789012345678> <@&123456789012345678>")).toEqual([]);
  });

  test("a shared name means nobody, a name without Discord is left to the database", () => {
    expect(mentionedIn("@sam", [admin("sam", "shared-name"), admin("Sam", "shared-name")])).toEqual([]);
    expect(mentionedIn("@kim", [admin("kim", "no-discord")])).toEqual(["id:kim"]);
    expect(mentionedIn("@", [])).toEqual([]);
  });
});

describe("mentionQuery", () => {
  const at = (marked: string) => mentionQuery(marked.replace("|", ""), marked.indexOf("|"));

  test("what is typed after the @ at the caret", () => {
    expect(at("@|")).toEqual({ start: 0, query: "" });
    expect(at("Hi (@le|e, look")).toEqual({ start: 4, query: "le" });
  });

  test("nothing past the name, or in an address", () => {
    expect(at("@lee |")).toBeNull();
    expect(at("me@le|")).toBeNull();
    expect(at("no at|")).toBeNull();
  });
});

test("matchAdmins: names that start with it first", () => {
  const admins = [admin("ashlee"), admin("lee"), admin("Leeroy"), admin("sam")];
  expect(matchAdmins(admins, "LEE").map((one) => one.name)).toEqual(["lee", "Leeroy", "ashlee"]);
  expect(matchAdmins(admins, "")).toHaveLength(4);
});
