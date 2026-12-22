import { describe, expect, it } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { asContentType, CONTENT_TYPE_IDS, CONTENT_TYPES, isContentType, withKnownType } from "./content-types";
import { contentPath, isContentPath } from "./paths";
import { cmsTags, isCmsTag } from "./tags";

describe("asContentType", () => {
  it("keeps known types and throws on anything else", () => {
    for (const type of CONTENT_TYPE_IDS) expect(asContentType(type)).toBe(type);
    // "toString" is on every object, so on the list too.
    for (const value of ["news", "", "toString", null, undefined, 3]) {
      expect(isContentType(value)).toBe(false);
      expect(() => asContentType(value)).toThrow("Unknown content type");
    }
  });
});

describe("withKnownType", () => {
  it("leaves out a row of an unknown type, and says so", () => {
    const errors: unknown[] = [];
    const rows = [{ id: 1, type: "guide" }, { id: 2, type: "news" }, { id: 3, type: "blog" }];
    expect(withKnownType(rows, (error) => errors.push(error)).map((row) => row.id)).toEqual([1, 3]);
    expect(errors.map(String)).toEqual(['Error: Unknown content type: "news"']);
  });
});

it("gives every type a cache tag and an address the site accepts", () => {
  for (const type of CONTENT_TYPE_IDS) {
    expect(isCmsTag(cmsTags.list(type))).toBe(true);
    expect(isContentPath(contentPath(type, "a-post"))).toBe(true);
  }
});

// The database has no enum for the type, but names types in CHECKs and
// functions. The last mention of each, over all migrations, is what it has now.
// Written another way since? Then change the pattern here too.
describe("the database", () => {
  const dir = join(import.meta.dir, "../../../supabase/migrations");
  const migrations = readdirSync(dir)
    .filter((file) => file.endsWith(".sql"))
    .sort()
    .map((file) => readFileSync(join(dir, file), "utf8"))
    .join("\n");
  const typesIn = (pattern: RegExp) => {
    const last = [...migrations.matchAll(pattern)].at(-1)?.[1] ?? "";
    return [...last.matchAll(/'(\w+)'/g)].map((match) => match[1]!).sort();
  };

  it.each(["cms_content_type_check", "cms_content_published_type_check", "cms_slug_redirects_type_check"])(
    "accepts the types in the list (%s)",
    (check) => {
      expect(typesIn(new RegExp(`${check}\\s+CHECK \\(type IN \\(([^)]*)\\)`, "g"))).toEqual([...CONTENT_TYPE_IDS].sort());
    },
  );

  it.each([
    ["hasSections", /c\.type <> ('\w+') AND p_sections IS NOT NULL/g],
    ["hasSections", /type = ('\w+') OR \(difficulty IS NULL/g],
    ["hasChallengeBlocks", /\(type = ('\w+')\) = \(challenge IS NOT NULL\)/g],
    ["hasReaderComments", /p_content_id AND p\.type IN \(([^)]*)\)/g],
    ["hasReaderComments", /v_type NOT IN \(([^)]*)\)/g],
  ] as const)("agrees on %s", (flag, pattern) => {
    expect(typesIn(pattern)).toEqual(CONTENT_TYPE_IDS.filter((type) => CONTENT_TYPES[type][flag]).sort());
  });
});
