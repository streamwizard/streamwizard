import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { cleanCommentText, commentsPageSchema, commentTextSchema, HIDDEN_CHARACTERS } from "./reader-comments";

const check = (text: string) => {
  const parsed = commentTextSchema.safeParse(text);
  return parsed.success ? parsed.data : null;
};

describe("cleaning a comment", () => {
  test("drops exactly the characters the database refuses", () => {
    const sql = readFileSync(
      new URL("../../../../supabase/migrations/20261228140000_reader_comments.sql", import.meta.url),
      "utf8",
    );
    const inSql = sql.match(/p_text,\s+E'\[([^\]]+)\]'/)![1]!;
    const pattern = new RegExp(
      `[\\0${inSql.replace(/\\\\U([0-9A-F]{8})/g, "\\u{$1}").replace(/\\\\u/g, "\\u")}]`,
      "u",
    );
    const ours = new RegExp(HIDDEN_CHARACTERS.source, "u");
    const different: string[] = [];
    for (let code = 0; code <= 0xe0fff; code++) {
      const character = String.fromCodePoint(code);
      if (pattern.test(character) !== ours.test(character)) different.push(code.toString(16));
    }
    expect(different).toEqual([]);
  });

  test("keeps what languages and emoji need", () => {
    for (const text of ["شكرا على الشرح", "שָׁלוֹם", "می\u200Cخواهم", "👨\u200D👩\u200D👧 ❤\uFE0F", "Tiếng Việt", "a\tb", "<b>1 < 2</b>"]) {
      expect(cleanCommentText(text)).toBe(text.normalize("NFC"));
    }
  });

  test("turned-around, invisible and broken text comes out readable", () => {
    expect(cleanCommentText("abc\u202Edef\u2066\u200B\uFEFF\u0007\u{E0041}\uD800")).toBe("abcdef");
    expect(cleanCommentText("  one \r\n \r\n\r\n\r\ntwo\u3000 ")).toBe("one\n\ntwo");
  });

  test("marks piled on one letter are cut to four", () => {
    expect([...cleanCommentText(`x${"\u0335".repeat(200)}y`)]).toHaveLength(6);
  });
});

describe("what fits", () => {
  test("counts an emoji as one character, like the database", () => {
    expect(check("🙂".repeat(1000))).not.toBeNull();
    expect(check("🙂".repeat(1001))).toBeNull();
    expect(check(`${"x".repeat(1000)}   `)).not.toBeNull();
    expect(check("x".repeat(20_001))).toBeNull();
  });

  test("nothing to read is nothing to post", () => {
    for (const text of ["", " \n ", "\u200B", "\u200D\u200C", "\u3164", "\u2800", "\uFE0F"]) expect(check(text)).toBeNull();
    expect(check("❤\uFE0F")).not.toBeNull();
  });

  test("thirty line breaks at most", () => {
    expect(check(`a${"\nb".repeat(30)}`)).not.toBeNull();
    expect(check(`a${"\nb".repeat(31)}`)).toBeNull();
  });
});

test("a page passes on the fields it names and nothing else", () => {
  const comment = { id: "1", name: "lee", team: false, body: "Hi", posted_at: "2026-12-22T10:00:00Z", state: "visible", mine: false };
  const page = { open: true, has_more: false, viewer: { name: "sam", blocked: false }, comments: [comment] };
  const more = {
    ...page,
    reports: 3,
    viewer: { ...page.viewer, email: "sam@example.test" },
    comments: [{ ...comment, user_id: "u1", open_reports: 2 }],
  };
  expect(commentsPageSchema.parse(more)).toEqual(page as never);
});
