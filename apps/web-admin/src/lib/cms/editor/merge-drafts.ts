import { deriveDraft, draftSchema, type ContentDraft, type ContentType, type DraftSection } from "@/lib/cms/draft";
import { orderedJson } from "@/lib/cms/editor/same-draft";
import { withoutFiles } from "@/lib/cms/media/doc-images";

// Two people changed the same post. Puts both sets of changes in one draft,
// field by field and, for a guide, section by section. What only one of them
// changed is taken from that one. What both changed is a clash: a person has
// to choose, so the result comes in two forms. Pure.

export type DraftField = Exclude<keyof ContentDraft, "sections">;

export type Clash =
  | { kind: "field"; field: DraftField }
  | { kind: "order" }
  /** "removed": one side deleted the section while the other wrote in it. */
  | { kind: "section"; id: string; title: string; how: "changed" | "removed by me" | "removed by them" };

export interface MergedDraft {
  clashes: Clash[];
  /** Both sets of changes, with my side of every clash. */
  mine: ContentDraft;
  /** Both sets of changes, with their side of every clash. The same as `mine` without clashes. */
  theirs: ContentDraft;
}

export interface MergeInput {
  type: ContentType;
  /** The last text both sides had. */
  base: ContentDraft;
  /**
   * What I sent without hearing whether it landed. Any of these can be what
   * they built on, so my own words in their version aren't a change of theirs.
   */
  sent: readonly ContentDraft[];
  mine: ContentDraft;
  theirs: ContentDraft;
}

type SetField = "tagIds" | "categoryIds";
/** One value with my side and their side. The same twice when there is nothing to choose. */
type Pair<T> = [mine: T, theirs: T];

/** A draft in comparable parts: "title", or "<section id>/body". */
function readParts(type: ContentType, draft: ContentDraft) {
  const raw = new Map<string, unknown>(Object.entries(draft));
  raw.delete("sections");
  for (const { id, title, anchor, body } of draft.sections) {
    raw.set(`${id}/title`, title);
    raw.set(`${id}/anchor`, anchor);
    raw.set(`${id}/body`, body);
  }

  // As a save would store it: a trailing space or a link that a save writes
  // down is no change. Only worked out when a part isn't literally the same.
  let stored: Map<string, unknown> | null = null;
  const readStored = () => {
    const { fields, sections } = deriveDraft(type, withoutFiles(draft));
    const parts = new Map([...raw].map(([part, value]) => [part, typeof value === "string" ? value.trim() : value]));
    parts.set("body", fields.body);
    parts.set("primaryCategoryId", fields.primary_category_id);
    parts.set("prerequisites", fields.prerequisites);
    parts.set("tagIds", [...draft.tagIds].sort());
    parts.set("categoryIds", [...draft.categoryIds].sort());
    for (const { id, body } of sections ?? []) parts.set(`${id}/body`, body);
    return parts;
  };
  return {
    draft,
    ids: draft.sections.map((section) => section.id),
    raw: (part: string) => raw.get(part),
    stored: (part: string) => (stored ??= readStored()).get(part),
  };
}
type Parts = ReturnType<typeof readParts>;

function same(part: string, a: Parts, b: Parts): boolean {
  if (a.raw(part) === b.raw(part)) return true;
  return orderedJson(a.stored(part)) === orderedJson(b.stored(part));
}

const sameList = (a: readonly string[], b: readonly string[]) => a.join() === b.join();

/**
 * The sections in `spine`'s order. The ones only `other` has go after the one
 * they follow there.
 */
function arrange(present: ReadonlySet<string>, spine: readonly string[], other: readonly string[]): string[] {
  const order = spine.filter((id) => present.has(id));
  other.forEach((id, index) => {
    if (!present.has(id) || order.includes(id)) return;
    const before = other.slice(0, index).filter((earlier) => order.includes(earlier)).at(-1);
    order.splice(before === undefined ? 0 : order.indexOf(before) + 1, 0, id);
  });
  return order;
}

export function mergeDrafts({ type, ...sides }: MergeInput): MergedDraft {
  const [mine, theirs, ...bases] = [sides.mine, sides.theirs, sides.base, ...sides.sent].map((draft) =>
    readParts(type, draft),
  ) as [Parts, Parts, Parts, ...Parts[]];
  const base = bases[0]!;
  const clashes: Clash[] = [];

  /** I left it as it was, in everything I sent too. */
  const isMineUntouched = (part: string) => bases.every((one) => same(part, one, mine));
  /** They left it as it was, or as I had sent it. */
  const isTheirsUntouched = (part: string) => bases.some((one) => same(part, one, theirs));

  /** Null when both sides changed it, each in their own way. */
  const settled = (part: string): Pair<unknown> | null => {
    if (same(part, mine, theirs) || isTheirsUntouched(part)) return [mine.raw(part), mine.raw(part)];
    return isMineUntouched(part) ? [theirs.raw(part), theirs.raw(part)] : null;
  };

  const mergeField = (field: DraftField): Pair<unknown> => {
    const pair = settled(field);
    if (pair) return pair;
    if (field === "tagIds" || field === "categoryIds") {
      const both = mergeSet(field);
      if (both) return [both, both];
    }
    clashes.push({ kind: "field", field });
    return [mine.raw(field), theirs.raw(field)];
  };

  /** Everything either side added, without what either side took off. Null when that is more than a post can have. */
  const mergeSet = (field: SetField): string[] | null => {
    const had = base.draft[field];
    const [my, their] = [mine.draft[field], theirs.draft[field]];
    const both = [
      ...my.filter((id) => their.includes(id) || !had.includes(id)),
      ...their.filter((id) => !my.includes(id) && !bases.some((one) => one.draft[field].includes(id))),
    ];
    return draftSchema.shape[field].safeParse(both).success ? both : null;
  };

  const mergeSection = (my: DraftSection, their: DraftSection): Pair<DraftSection> => {
    const { id } = my;
    const parts = { title: settled(`${id}/title`), body: settled(`${id}/body`) };
    if (!parts.title || !parts.body) clashes.push({ kind: "section", id, title: my.title, how: "changed" });
    // The link isn't something people write: whoever has one gives it.
    const anchor = isMineUntouched(`${id}/anchor`) ? their.anchor : (my.anchor ?? their.anchor);
    const side = (at: 0 | 1) =>
      ({
        id,
        title: parts.title ? parts.title[at] : [my, their][at]!.title,
        anchor,
        body: parts.body ? parts.body[at] : [my, their][at]!.body,
      }) as DraftSection;
    return [side(0), side(1)];
  };

  /** A section one of the two doesn't have. Null where it is gone. */
  const mergeLoneSection = (my: DraftSection | undefined, their: DraftSection | undefined): Pair<DraftSection | null> => {
    const { id, title } = (my ?? their)!;
    const text = [`${id}/title`, `${id}/body`];
    if (my) {
      // New, or in a save of mine that they may never have seen.
      if (!base.ids.includes(id)) return [my, my];
      if (text.every(isMineUntouched)) return [null, null];
      clashes.push({ kind: "section", id, title, how: "removed by them" });
      return [my, null];
    }
    const had = bases.filter((one) => one.ids.includes(id));
    if (had.length === 0) return [their!, their!];
    if (had.some((one) => text.every((part) => same(part, one, theirs)))) return [null, null];
    clashes.push({ kind: "section", id, title, how: "removed by me" });
    return [null, their!];
  };

  /** Whose order each side of the result has. */
  const mergeOrder = (): Pair<Parts> => {
    const shared = mine.ids.filter((id) => [theirs, ...bases].every((one) => one.ids.includes(id)));
    const orderIn = (one: Parts) => one.ids.filter((id) => shared.includes(id));
    const isOrder = (a: Parts, b: Parts) => sameList(orderIn(a), orderIn(b));
    if (isOrder(mine, theirs) || bases.some((one) => isOrder(one, theirs))) return [mine, mine];
    if (bases.every((one) => isOrder(one, mine))) return [theirs, theirs];
    clashes.push({ kind: "order" });
    return [mine, theirs];
  };

  const mergeSections = (): Pair<DraftSection[]> => {
    const find = (one: Parts, id: string) => one.draft.sections.find((section) => section.id === id);
    const merged = new Map(
      [...new Set([...mine.ids, ...theirs.ids])].map((id) => {
        const [my, their] = [find(mine, id), find(theirs, id)];
        return [id, my && their ? mergeSection(my, their) : mergeLoneSection(my, their)];
      }),
    );
    const spines = mergeOrder();
    const side = (at: 0 | 1) => {
      const present = new Set([...merged].filter(([, pair]) => pair[at]).map(([id]) => id));
      const other = spines[at] === mine ? theirs : mine;
      return arrange(present, spines[at].ids, other.ids).map((id) => merged.get(id)![at]!);
    };
    return [side(0), side(1)];
  };

  const fields = Object.keys(sides.mine).filter((key): key is DraftField => key !== "sections");
  const pairs = fields.map((field) => [field, mergeField(field)] as const);
  const sections = mergeSections();
  const result = (at: 0 | 1) =>
    ({
      ...Object.fromEntries(pairs.map(([field, pair]) => [field, pair[at]])),
      sections: sections[at],
    }) as unknown as ContentDraft;
  return { clashes, mine: result(0), theirs: result(1) };
}

/** Whether every clash in `now` was in `shown` already. */
export function isCovered(now: readonly Clash[], shown: readonly Clash[]): boolean {
  const key = (clash: Clash) => (clash.kind === "section" ? `${clash.id} ${clash.how}` : JSON.stringify(clash));
  const known = new Set(shown.map(key));
  return now.every((clash) => known.has(key(clash)));
}
