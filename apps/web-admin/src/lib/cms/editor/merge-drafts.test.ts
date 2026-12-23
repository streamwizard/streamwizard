import { describe, expect, test } from "bun:test";
import type { ContentDraft } from "@/lib/cms/draft";
import { isCovered, mergeDrafts, type Clash, type MergeInput } from "@/lib/cms/editor/merge-drafts";
import { doc, guideOf, id, section } from "./__fixtures__/guide";
import { randomFrom } from "./__fixtures__/random";

const base = guideOf();
const merge = (mine: Partial<ContentDraft>, theirs: Partial<ContentDraft>, more: Partial<MergeInput> = {}) =>
  mergeDrafts({ type: "guide", base, sent: [], mine: guideOf(mine), theirs: guideOf(theirs), ...more });
const order = (draft: ContentDraft) => draft.sections.map((one) => Number(one.id.slice(-2))).join(" ");
/** Nothing to choose: one draft with both sets of changes. */
const merged = (...args: Parameters<typeof merge>) => {
  const result = merge(...args);
  expect(result.clashes).toEqual([]);
  expect(result.mine).toEqual(result.theirs);
  return result.mine;
};

describe("fields", () => {
  test("each side's own changes are both in", () => {
    const result = merged({ title: "Mine", noindex: true }, { body: doc("Theirs"), summary: "Theirs" });
    expect(result).toEqual(guideOf({ title: "Mine", noindex: true, body: doc("Theirs"), summary: "Theirs" }));
  });

  test("the same field changed by both has to be chosen, and the rest of both is in either choice", () => {
    const result = merge(
      { body: doc("Mine"), title: "My title" },
      { body: doc("Theirs"), excerpt: "Their excerpt" },
    );
    expect(result.clashes).toEqual([{ kind: "field", field: "body" }]);
    const both = { title: "My title", excerpt: "Their excerpt" };
    expect(result.mine).toEqual(guideOf({ ...both, body: doc("Mine") }));
    expect(result.theirs).toEqual(guideOf({ ...both, body: doc("Theirs") }));
  });

  test("the same change on both sides is no clash", () => {
    expect(merged({ title: "Same" }, { title: " Same " }).title).toBe("Same");
  });

  test("a field that one side emptied counts as changed", () => {
    expect(merged({ title: "" }, {}).title).toBe("");
    expect(merge({ title: "" }, { title: "Theirs" }).clashes).toEqual([{ kind: "field", field: "title" }]);
  });

  test("the id a save fills in for a link is no change of theirs", () => {
    const linking = (postId?: string) => {
      const marks = [{ type: "link", attrs: { href: "/blog/a", ...(postId && { postId }) } }];
      return { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "this", marks }] }] } as ContentDraft["body"];
    };
    const result = mergeDrafts({
      ...{ type: "guide", base: guideOf({ body: linking() }), sent: [] },
      mine: guideOf({ body: doc("Rewritten") }),
      theirs: guideOf({ body: linking(id(1)), title: "Theirs" }),
    });
    expect(result.clashes).toEqual([]);
    expect(result.mine).toMatchObject({ title: "Theirs", body: doc("Rewritten") });
  });

  test("what a save writes down by itself is no change of theirs", () => {
    const mine = { body: { type: "doc", content: [{ type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "Setup" }] }] } } as const;
    const stored = structuredClone(mine) as unknown as { body: ContentDraft["body"] };
    stored.body.content![0]!.attrs = { anchor: "setup", level: 2 };
    const start = guideOf(mine as unknown as Partial<ContentDraft>);
    const result = mergeDrafts({
      type: "guide",
      base: start,
      sent: [],
      mine: { ...start, body: doc("Rewritten") },
      theirs: { ...guideOf(stored), title: "Theirs" },
    });
    expect(result.clashes).toEqual([]);
    expect(result.mine).toMatchObject({ title: "Theirs", body: doc("Rewritten") });
  });

  test("a new file behind the same image is no change", () => {
    const image = (src: string) => ({ type: "doc", content: [{ type: "image", attrs: { assetId: id(90), alt: "x", src } }] }) as ContentDraft["body"];
    const result = mergeDrafts({
      type: "blog",
      base: guideOf({ sections: [], body: image("a.png") }),
      sent: [],
      mine: guideOf({ sections: [], body: doc("Mine") }),
      theirs: guideOf({ sections: [], body: image("b.png") }),
    });
    expect(result.clashes).toEqual([]);
    expect(result.mine.body).toEqual(doc("Mine"));
  });
});

describe("tags and categories", () => {
  const ids = (...numbers: number[]) => numbers.map(id);

  test("both sides' additions and removals count", () => {
    const had = guideOf({ tagIds: ids(1, 2, 3), categoryIds: ids(1) });
    const result = merged(
      { tagIds: ids(1, 2, 3, 4), categoryIds: ids(1, 5) },
      { tagIds: ids(2, 3, 6), categoryIds: ids(1, 7) },
      { base: had },
    );
    expect(result.tagIds).toEqual(ids(2, 3, 4, 6));
    expect(result.categoryIds).toEqual(ids(1, 5, 7));
  });

  test("another order is no change", () => {
    const had = guideOf({ tagIds: ids(1, 2) });
    expect(merged({ tagIds: ids(1, 2, 3) }, { tagIds: ids(2, 1) }, { base: had }).tagIds).toEqual(ids(1, 2, 3));
  });

  test("a tag I took off after a save without an answer doesn't come back", () => {
    const result = merged({ tagIds: ids(5) }, { tagIds: ids(4, 6) }, { sent: [guideOf({ tagIds: ids(4) })] });
    expect(result.tagIds).toEqual(ids(5, 6));
  });

  test("more than a post can have is a choice, not a save that never works", () => {
    const [mine, theirs] = [ids(1, 2, 3, 4, 5, 6), ids(11, 12, 13, 14, 15)];
    const result = merge({ categoryIds: mine }, { categoryIds: theirs });
    expect(result.clashes).toEqual([{ kind: "field", field: "categoryIds" }]);
    expect([result.mine.categoryIds, result.theirs.categoryIds]).toEqual([mine, theirs]);
  });
});

describe("sections", () => {
  const [one, two, three] = [section(1), section(2), section(3)];

  test("changes in different sections are both in", () => {
    const result = merged({ sections: [section(1, "Mine"), two, three] }, { sections: [one, two, section(3, "Theirs")] });
    expect(result.sections).toEqual([section(1, "Mine"), two, section(3, "Theirs")]);
  });

  test("a title and a text of one section are two parts", () => {
    const result = merged({ sections: [section(1, "Mine"), two, three] }, { sections: [section(1, "Text 1", "Theirs"), two, three] });
    expect(result.sections[0]).toEqual(section(1, "Mine", "Theirs"));
  });

  test("the same section changed by both has to be chosen", () => {
    const result = merge(
      { sections: [section(1, "Mine"), section(2, "Also mine"), three] },
      { sections: [section(1, "Theirs"), two, section(3, "Also theirs")] },
    );
    expect(result.clashes).toEqual([{ kind: "section", id: id(1), title: "Section 1", how: "changed" }]);
    expect(result.mine.sections).toEqual([section(1, "Mine"), section(2, "Also mine"), section(3, "Also theirs")]);
    expect(result.theirs.sections).toEqual([section(1, "Theirs"), section(2, "Also mine"), section(3, "Also theirs")]);
  });

  test("a section one side removed and the other left alone is gone", () => {
    expect(order(merged({ sections: [one, three] }, { title: "Theirs" }))).toBe("1 3");
    expect(order(merged({ title: "Mine" }, { sections: [one, three] }))).toBe("1 3");
  });

  test("a section one side removed and the other wrote in has to be chosen", () => {
    const edited = [one, section(2, "Edited"), three];
    const byMe = merge({ sections: [one, three] }, { sections: edited });
    expect(byMe.clashes).toEqual([{ kind: "section", id: id(2), title: "Section 2", how: "removed by me" }]);
    expect([order(byMe.mine), order(byMe.theirs)]).toEqual(["1 3", "1 2 3"]);
    const byThem = merge({ sections: edited }, { sections: [one, three] });
    expect(byThem.clashes).toEqual([{ kind: "section", id: id(2), title: "Section 2", how: "removed by them" }]);
    expect([order(byThem.mine), order(byThem.theirs)]).toEqual(["1 2 3", "1 3"]);
    expect(byThem.mine.sections[1]!.body).toEqual(doc("Edited"));
  });

  test("new sections of both sides are in, each where it was put", () => {
    const result = merged({ sections: [one, section(4), two, three] }, { sections: [section(5), one, two, three, section(6)] });
    expect(order(result)).toBe("5 1 4 2 3 6");
  });

  test("one side moved sections: that order, with the other's new one after its neighbour", () => {
    const moved = [three, one, two];
    expect(order(merged({ sections: moved }, { sections: [one, section(4), two, three] }))).toBe("3 1 4 2");
    expect(order(merged({ sections: [one, section(4), two, three] }, { sections: moved }))).toBe("3 1 4 2");
  });

  test("both moved them, each differently: the order has to be chosen, and no section goes", () => {
    const result = merge({ sections: [three, one, two, section(4)] }, { sections: [two, one, three, section(5)] });
    expect(result.clashes).toEqual([{ kind: "order" }]);
    expect([order(result.mine), order(result.theirs)]).toEqual(["3 5 1 2 4", "2 4 1 3 5"]);
  });

  test("both moved them the same way is no clash", () => {
    expect(order(merged({ sections: [two, one, three] }, { sections: [two, one, three] }))).toBe("2 1 3");
  });
});

describe("a save of mine without an answer", () => {
  test("my own words in their version are no change of theirs", () => {
    // They built on "First", which landed without this editor knowing.
    const result = merged({ body: doc("First and more") }, { body: doc("First"), title: "Theirs" }, { sent: [guideOf({ body: doc("First") })] });
    expect(result).toMatchObject({ title: "Theirs", body: doc("First and more") });
  });

  test("text I took back since then stays taken back", () => {
    const result = merged({}, { body: doc("First"), title: "Theirs" }, { sent: [guideOf({ body: doc("First") })] });
    expect(result.body).toEqual(doc("Introduction"));
  });

  test("a section only in that save isn't lost when their version doesn't have it", () => {
    const withNew = [section(1), section(2), section(3), section(4)];
    expect(order(merged({ sections: withNew }, { title: "Theirs" }, { sent: [guideOf({ sections: withNew })] }))).toBe("1 2 3 4");
  });
});

test("a banner covers the same clashes, and not a new one", () => {
  const clash = (number: number, how: "changed" | "removed by me" = "changed"): Clash => ({ kind: "section", id: id(number), title: "Any", how });
  const body: Clash = { kind: "field", field: "body" };
  expect(isCovered([body, clash(1)], [clash(1), body, clash(2)])).toBe(true);
  expect(isCovered([{ ...clash(1), title: "Renamed" } as Clash], [clash(1)])).toBe(true);
  expect(isCovered([clash(1, "removed by me")], [clash(1)])).toBe(false);
  expect(isCovered([body, { kind: "order" }], [body])).toBe(false);
});

describe("any two sets of changes", () => {
  const SEED = 692;
  const ROUNDS = 6_000;
  /** Each test plays this many, so its time limit catches one that hangs and not a busy machine. */
  const PER_TEST = 1_000;
  const FIRST_SEEDS = Array.from({ length: ROUNDS / PER_TEST }, (_, part) => SEED + part * PER_TEST);

  /** A few random changes. Every text one side writes is a word nobody else uses. */
  function edit(draft: ContentDraft, side: string, random: () => number): ContentDraft {
    const upTo = (most: number) => Math.floor(random() * most);
    let next = structuredClone(draft);
    for (let change = 0; change < 1 + upTo(4); change++) {
      const word = `${side}${change}`;
      const at = upTo(next.sections.length);
      const dice = upTo(8);
      if (dice === 0) next.title = word;
      if (dice === 1) next.body = doc(word);
      if (dice === 2) next.tagIds = random() < 0.5 ? next.tagIds.slice(1) : [...next.tagIds, id(side === "mine" ? 60 + change : 70 + change)];
      if (dice === 3 && next.sections[at]) next.sections[at]!.body = doc(word);
      if (dice === 4 && next.sections[at]) next.sections[at]!.title = word;
      if (dice === 5) next.sections.splice(at, 1);
      if (dice === 6) next.sections.splice(at, 0, section((side === "mine" ? 10 : 20) + change, word));
      if (dice === 7) next.sections.splice(upTo(next.sections.length), 0, ...next.sections.splice(at, 1));
      next = structuredClone(next);
    }
    return next;
  }
  const words = (draft: ContentDraft, side: string) => new Set(JSON.stringify(draft).match(new RegExp(`${side}\\d`, "g")));
  const missing = (from: ContentDraft, draft: ContentDraft, side: string) =>
    [...words(from, side)].filter((word) => !words(draft, side).has(word));

  test.each(FIRST_SEEDS)("from %i: each choice has all of that side's text, and nothing of the other's goes without being asked about", (first) => {
    const seen = { clean: 0, clash: 0 };
    for (let round = first; round < first + PER_TEST; round++) {
      const random = randomFrom(round);
      const start = guideOf({ tagIds: [id(51), id(52)] });
      const [mine, theirs] = [edit(start, "mine", random), edit(start, "theirs", random)];
      const input = { type: "guide", base: start, sent: [], mine, theirs } as const;
      const result = mergeDrafts(input);
      const about = `round ${round}: ${JSON.stringify(result.clashes)}`;
      const clashing = result.clashes.some((clash) => clash.kind !== "order");
      seen[result.clashes.length ? "clash" : "clean"]++;

      expect(missing(mine, result.mine, "mine"), about).toEqual([]);
      expect(missing(theirs, result.theirs, "theirs"), about).toEqual([]);
      if (!clashing) {
        expect(missing(theirs, result.mine, "theirs"), about).toEqual([]);
        expect(missing(mine, result.theirs, "mine"), about).toEqual([]);
      }
      // Whatever a choice leaves out of the other side was in a part the banner names.
      const asked = result.clashes.flatMap((clash) => {
        const parts = [mine, theirs].map((side) => {
          if (clash.kind === "field") return side[clash.field];
          return clash.kind === "section" ? side.sections.find((one) => one.id === clash.id) : null;
        });
        return JSON.stringify(parts);
      });
      for (const word of [...missing(theirs, result.mine, "theirs"), ...missing(mine, result.theirs, "mine")])
        expect(asked.some((part) => part.includes(word)), `${about} ${word}`).toBe(true);

      for (const draft of [result.mine, result.theirs]) {
        const ids = draft.sections.map((one) => one.id);
        expect(new Set(ids).size, about).toBe(ids.length);
      }
      // The other person's editor, merging the same two, comes to the same clashes.
      expect(mergeDrafts({ ...input, mine: theirs, theirs: mine }).clashes.length, about).toBe(result.clashes.length);
    }
    // It has to have been about something.
    expect(Math.min(seen.clean, seen.clash)).toBeGreaterThan(PER_TEST / 10);
  }, 30_000);
});
