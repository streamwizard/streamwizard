import type { DocMark } from "../doc";
import { align } from "./sequence";

// The words of one block next to the words it had: what came, what went, and
// what stayed but got other formatting. Text and formatting are compared
// separately, so "bold added" doesn't read as a rewritten sentence.

/** A stretch of text with the same formatting throughout. */
export interface TextRun {
  text: string;
  /** Sorted by type. A line break and an unknown inline node are marks here too, see blocks.ts. */
  marks: DocMark[];
}

export type TextPart =
  | ({ kind: "same" | "removed" | "added" } & TextRun)
  /** The same text, with other formatting than it had (`was`). */
  | ({ kind: "format"; was: DocMark[] } & TextRun);

/** Words, white space and punctuation apart, so adding a word leaves the one before it alone. An emoji stays whole. */
const TOKENS =
  /[\p{L}\p{N}\p{M}_]+|\s+|\p{Extended_Pictographic}(?:\p{Emoji_Modifier}|\u{FE0F}|\u{200D}\p{Extended_Pictographic})*|[^\p{L}\p{N}\p{M}_\s]/gu;

const tokens = (text: string): string[] => text.match(TOKENS) ?? [];
const lines = (text: string): string[] => text.match(/[^\n]*\n|[^\n]+$/g) ?? [];

export const marksKey = (marks: DocMark[]): string => JSON.stringify(marks);

/** Hands out a run list piece by piece, by length. */
function reader(runs: TextRun[]) {
  let index = 0;
  let offset = 0;
  return (length: number): TextRun[] => {
    const out: TextRun[] = [];
    while (length > 0) {
      const run = runs[index]!;
      const text = run.text.slice(offset, offset + length);
      out.push({ text, marks: run.marks });
      length -= text.length;
      offset += text.length;
      if (offset >= run.text.length) {
        index++;
        offset = 0;
      }
    }
    return out;
  };
}

/** How much text each step covers: kept on both sides, or replaced. */
interface Stretch {
  same: boolean;
  a: string;
  b: string;
}

function stretches(a: string[], b: string[]): Stretch[] {
  const out: Stretch[] = [];
  let i = 0;
  let j = 0;
  const replaced = (toI: number, toJ: number) => {
    if (i < toI || j < toJ) out.push({ same: false, a: a.slice(i, toI).join(""), b: b.slice(j, toJ).join("") });
  };
  for (const [x, y] of align(a, b)) {
    replaced(x, y);
    out.push({ same: true, a: a[x]!, b: b[y]! });
    i = x + 1;
    j = y + 1;
  }
  replaced(a.length, b.length);
  return out;
}

/** Spaces between two replaced words are part of the replacement: "old text" to "new words" is one change. */
function joinAcrossSpaces(list: Stretch[]): Stretch[] {
  const out: Stretch[] = [];
  list.forEach((stretch, index) => {
    const between =
      stretch.same && /^[^\S\n]+$/.test(stretch.a) && out.at(-1)?.same === false && list[index + 1]?.same === false;
    const last = out.at(-1);
    if (last && !last.same && (between || !stretch.same)) {
      last.a += stretch.a;
      last.b += stretch.b;
    } else out.push({ ...stretch });
  });
  return out;
}

/**
 * Every part in reading order. The "removed", "same" and "format" text
 * together is the old text, the "added", "same" and "format" text the new one.
 * `byLine` matches whole lines first, which is how code changes.
 */
export function diffRuns(before: TextRun[], after: TextRun[], byLine = false): TextPart[] {
  const a = before.map((run) => run.text).join("");
  const b = after.map((run) => run.text).join("");
  const byWord = (x: string, y: string) => stretches(tokens(x), tokens(y));
  const all = byLine
    ? stretches(lines(a), lines(b)).flatMap((stretch) => (stretch.same ? [stretch] : byWord(stretch.a, stretch.b)))
    : byWord(a, b);

  const parts: TextPart[] = [];
  const push = (part: TextPart) => {
    const last = parts.at(-1);
    const joins =
      last?.kind === part.kind &&
      marksKey(last.marks) === marksKey(part.marks) &&
      (last.kind !== "format" || part.kind !== "format" || marksKey(last.was) === marksKey(part.was));
    if (last && joins) last.text += part.text;
    else parts.push(part);
  };
  const readA = reader(before);
  const readB = reader(after);
  for (const stretch of joinAcrossSpaces(all)) {
    const was = readA(stretch.a.length);
    const now = readB(stretch.b.length);
    if (!stretch.same) {
      for (const run of was) push({ kind: "removed", ...run });
      for (const run of now) push({ kind: "added", ...run });
      continue;
    }
    // The same text, cut wherever either side's formatting changes.
    const readWas = reader(was);
    for (const run of now) {
      let from = 0;
      for (const old of readWas(run.text.length)) {
        const text = run.text.slice(from, (from += old.text.length));
        push(
          marksKey(old.marks) === marksKey(run.marks)
            ? { kind: "same", text, marks: run.marks }
            : { kind: "format", text, marks: run.marks, was: old.marks },
        );
      }
    }
  }
  return parts;
}

/** The same for a plain text field, like a title or a caption. */
export function diffPlainText(before: string, after: string): TextPart[] {
  const runs = (text: string): TextRun[] => (text ? [{ text, marks: [] }] : []);
  return diffRuns(runs(before), runs(after));
}
