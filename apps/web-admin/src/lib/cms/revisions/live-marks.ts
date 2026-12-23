import { sanitizeDoc, type Doc } from "@repo/cms";
import { blockPaths } from "@repo/cms/diff/blocks";
import { blockName, changeNotes, movedWords } from "@repo/cms/diff/describe";
import { diffDocs, type BlockChange, type DocDiff } from "@repo/cms/diff/diff-docs";
import { diffIds } from "@repo/cms/diff/sequence";
import type { ContentDraft, DraftSection } from "@/lib/cms/draft";
import { docWithoutFiles } from "@/lib/cms/media/doc-images";
import { sectionChanges, type SectionChange } from "./compare-content";

// What the editor shows in the margin of a post that is live: every block and
// section that isn't what is on the site. The history compares the same way
// (compare-content.ts), so the two say the same. Pure.

/** The text of a post, as it is on the site. */
export type LiveText = Pick<ContentDraft, "body" | "sections">;

export type MarkKind = "added" | "changed" | "removed";

export interface BlockMark {
  kind: MarkKind;
  words: string;
  /** The block it is next to, as child indexes from the root. */
  path: number[];
  /** For something that was removed: on which side of that block. */
  edge?: "above" | "below";
  /** What the history lists for it. Empty when it can't say what differs. */
  changes: BlockChange[];
}

export interface SectionMarks {
  /** What happened to the section, apart from its text. */
  words: string[];
  /** Null when it is the same. */
  change: SectionChange | null;
  /** The sections that were removed right above it. */
  removed: SectionChange[];
}

export interface LiveMarks {
  /** By section id, and BODY. */
  texts: ReadonlyMap<string, BlockMark[]>;
  /** By section id. Under END what was removed below the last one. */
  sections: ReadonlyMap<string, SectionMarks>;
}

export const BODY = "body";
export const END = "end";
export const NO_MARKS: LiveMarks = { texts: new Map(), sections: new Map() };

/** What a save makes of a text. As it is on screen when that would leave a block out: the marks need every one. */
function asSaved(doc: Doc): Doc {
  const saved = sanitizeDoc(doc).doc;
  return docWithoutFiles(blockPaths(saved.content).length === blockPaths(doc.content).length ? saved : doc);
}

function wordsFor(change: Exclude<BlockChange, { kind: "same" | "removed" }>): string {
  const name = blockName(change.after).toLowerCase();
  if (change.kind === "added") return `New ${name}`;
  return [`Changed ${name}`, changeNotes(change).map((note) => note.text).join(", ")].filter(Boolean).join(": ");
}

function removedMark(changes: Extract<BlockChange, { kind: "removed" }>[], path: number[], edge: "above" | "below"): BlockMark {
  const what = changes.length === 1 ? blockName(changes[0]!.before).toLowerCase() : `${changes.length} blocks`;
  return { kind: "removed", words: `Removed here: ${what}`, path, edge, changes };
}

function blockMarks(diff: DocDiff, doc: Doc): BlockMark[] {
  if (!diff.changed) return [];
  const paths = blockPaths(doc.content);
  // A text without blocks still has a line to write on.
  const pathOf = (block: number) => paths[block] ?? [0];
  if (diff.unexplained) return [{ kind: "changed", words: "Something else changed here", path: pathOf(0), changes: [] }];

  const marks: BlockMark[] = [];
  let removed: Extract<BlockChange, { kind: "removed" }>[] = [];
  let block = -1;
  for (const change of diff.changes) {
    if (change.kind === "removed") {
      removed.push(change);
      continue;
    }
    block++;
    if (removed.length > 0) marks.push(removedMark(removed, pathOf(block), "above"));
    removed = [];
    if (change.kind !== "same") marks.push({ kind: change.kind, words: wordsFor(change), path: pathOf(block), changes: [change] });
  }
  if (removed.length > 0) marks.push(removedMark(removed, pathOf(Math.max(0, block)), "below"));
  return marks;
}

function sectionWords(change: SectionChange): string[] {
  if (change.kind === "added") return ["New section"];
  return [
    ...(change.titleParts.some((part) => part.kind !== "same") ? ["Other title"] : []),
    ...(change.moved === 0 ? [] : [movedWords(change.moved)]),
    ...(change.anchor ? ["Other link to this section"] : []),
  ];
}

/**
 * Compares a draft with the live text, and remembers each text it compared for
 * as long as neither side of it changes: after an edit in a long guide that
 * leaves one section to do.
 */
export function createLiveComparison(live: LiveText) {
  const known = new WeakMap<Doc, WeakMap<Doc, DocDiff>>();
  const marksOf = new WeakMap<DocDiff, BlockMark[]>();
  const liveSections = new Map(live.sections.map((section) => [section.id, section]));

  const compare = (before: Doc, after: Doc): DocDiff => {
    const found = known.get(before)?.get(after);
    if (found) return found;
    const diff = diffDocs(docWithoutFiles(before), asSaved(after));
    known.set(before, (known.get(before) ?? new WeakMap()).set(after, diff));
    return diff;
  };
  const marks = (diff: DocDiff, doc: Doc): BlockMark[] => {
    const found = marksOf.get(diff) ?? blockMarks(diff, doc);
    marksOf.set(diff, found);
    return found;
  };

  /** A section as a save stores it. Without a title it has no link here yet, and keeps the one it had. */
  const saved = (section: DraftSection): DraftSection => ({
    ...section,
    title: section.title.trim(),
    anchor: section.anchor ?? liveSections.get(section.id)?.anchor ?? null,
  });

  return {
    /** The comparisons that take time, one per text, to spread them out. `all` does what is left of them. */
    steps: (draft: LiveText): (() => void)[] => [
      () => void compare(live.body, draft.body),
      ...draft.sections.flatMap(({ id, body }) => {
        const before = liveSections.get(id)?.body;
        return before ? [() => void compare(before, body)] : [];
      }),
    ],
    all: (draft: LiveText): LiveMarks => {
      const changes = new Map(
        sectionChanges(live.sections, draft.sections.map(saved), compare).map((change) => [change.id, change]),
      );
      const texts = new Map([[BODY, marks(compare(live.body, draft.body), draft.body)]]);
      const sections = new Map<string, SectionMarks>();
      let removed: SectionChange[] = [];
      const steps = diffIds(live.sections.map(({ id }) => id), draft.sections.map(({ id }) => id));
      for (const step of steps) {
        if (step.kind === "removed") {
          removed.push(changes.get(live.sections[step.a]!.id)!);
          continue;
        }
        const { id, body } = draft.sections[step.b]!;
        const change = changes.get(id) ?? null;
        if (change) texts.set(id, marks(change.body, body));
        if (change || removed.length > 0) sections.set(id, { words: change ? sectionWords(change) : [], change, removed });
        removed = [];
      }
      if (removed.length > 0) sections.set(END, { words: [], change: null, removed });
      return { texts, sections };
    },
  };
}
