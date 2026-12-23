import type { Node as PMNode } from "@tiptap/pm/model";
import type { Selection } from "@tiptap/pm/state";
import type { TocEntry } from "@repo/cms";
import { ALIKE, sharedWords, wordsOf } from "@repo/cms/publish/find-place";
import { straightQuotes } from "@repo/cms/quotes";
import { QUOTE_BESIDE, QUOTE_MAX, type CommentQuote } from "@/schemas/cms-comments";
import { postText } from "./post-text";

// What a comment quotes, and where that is in the post later on. Pure. The
// post can say the same thing twice, and what was quoted can be gone while the
// other one isn't, so finding the words is not enough: rather nothing than the
// wrong place.

/** One of the texts of a post: the body or intro, or that of a guide section. */
export interface PostPart {
  doc: PMNode;
  section?: number;
}

export type QuotePlace<Part extends PostPart = PostPart> =
  | { found: true; part: Part; from: number; to: number }
  | { found: false; why: "gone" | "unclear" };

type Toc = readonly Pick<TocEntry, "anchor">[];

const LETTER = /[\p{L}\p{N}]/u;

/** Half an emoji can't be stored. */
const wholeCharacters = (text: string) => text.replace(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/g, "");

/** What is around the characters from `start` up to `end`. */
const around = (shown: string, start: number, end: number) => ({
  before: wholeCharacters(shown.slice(Math.max(0, start - QUOTE_BESIDE), start)),
  after: wholeCharacters(shown.slice(end, end + QUOTE_BESIDE)),
});

/** Text to compare: on one line, with straight quotes. */
const plainText = (text: string) => straightQuotes(text).replace(/\s+/g, " ");

/** The link of the heading a place is under. Null above the first one. */
export function headingAbove(
  parts: readonly PostPart[],
  toc: Toc,
  part: PostPart,
  pos: number,
): string | null {
  const order = ({ section = -1 }: PostPart) => section;
  let above = -1;
  for (const one of parts) {
    if (order(one) > order(part)) continue;
    // A section's title is a heading too.
    if (one.section !== undefined) above++;
    one.doc.descendants((node, at) => {
      if (node.type.name === "heading" && (one !== part || at < pos)) above++;
    });
  }
  return toc[above]?.anchor ?? null;
}

interface Occurrence<Part> {
  part: Part;
  from: number;
  to: number;
  before: string;
  after: string;
}

/** Everywhere the post has these words. `before` and `after` are what was next to them. */
function occurrences<Part extends PostPart>(
  parts: readonly Part[],
  words: string,
  before: string,
  after: string,
): Occurrence<Part>[] {
  // "art" isn't in "start", unless half a word is what was selected.
  const cuts = (left: string, right: string) => LETTER.test(left.at(-1) ?? "") && LETTER.test(right[0] ?? "");
  const [cutBefore, cutAfter] = [cuts(before, words), cuts(words, after)];
  return parts.flatMap((part) => {
    const { shown, plain, positions } = postText(part.doc);
    const found: Occurrence<Part>[] = [];
    for (let at = plain.indexOf(words); at !== -1; at = plain.indexOf(words, at + 1)) {
      const end = at + words.length;
      const beside = around(shown, at, end);
      if ((cuts(beside.before, words) && !cutBefore) || (cuts(words, beside.after) && !cutAfter)) continue;
      found.push({ part, from: positions[at]!, to: positions[end - 1]! + 1, ...beside });
    }
    return found;
  });
}

/** The first `QUOTE_MAX` characters, up to the end of a word. */
function endOfQuote(plain: string, start: number, end: number): number {
  if (end - start <= QUOTE_MAX) return end;
  const space = plain.lastIndexOf(" ", start + QUOTE_MAX);
  if (space > start) return space;
  return start + wholeCharacters(plain.slice(start, start + QUOTE_MAX)).length;
}

/**
 * The selected text, as a comment stores it, and where it starts. Null when
 * there is no text in the selection: just the cursor, an image. Of cells that
 * aren't next to each other in the text, like a column, it is the first.
 */
export function quoteSelection(
  parts: readonly PostPart[],
  part: PostPart,
  selection: Selection,
): { quote: CommentQuote; from: number } | null {
  const { shown, plain, positions } = postText(part.doc);
  const indexOf = (pos: number) => {
    const index = positions.findIndex((position) => position >= pos);
    return index === -1 ? positions.length : index;
  };
  let start = 0;
  let end = 0;
  for (const { $from, $to } of [...selection.ranges].sort((a, b) => a.$from.pos - b.$from.pos)) {
    let [from, to] = [indexOf($from.pos), indexOf($to.pos)];
    while (from < to && plain[from] === " ") from++;
    while (from < to && plain[to - 1] === " ") to--;
    if (from === to) continue;
    if (start === end) start = from;
    // More than the space between two blocks: something else is in between.
    else if (from > end + 1) break;
    end = to;
  }
  if (start === end) return null;

  const stop = endOfQuote(plain, start, end);
  const { before, after } = around(shown, start, stop);
  const count = occurrences(parts, plain.slice(start, stop), before, after).length;
  return {
    quote: { text: shown.slice(start, stop), before, after, count: Math.max(1, count), cut: stop < end },
    from: positions[start]!,
  };
}

/** So many words say enough by themselves when the post has them only once. */
const TELLING = 5;
/** And so many when only one is under the same heading. */
const TELLING_UNDER_HEADING = 3;

type Beside = Pick<CommentQuote, "before" | "after">;
const isSame = (was: string, is: string) => plainText(was) === plainText(is);
const inBlock = ({ before, after }: Beside): Beside => ({
  before: before.slice(before.lastIndexOf("\n") + 1),
  after: after.split("\n", 1)[0]!,
});

/** Whether one side still says about the same. For a text there is only one of. */
function hasMostly(was: Beside, is: Beside): boolean {
  const kept = (a: string, b: string) => wordsOf(a).length >= 2 && sharedWords(a, b) >= ALIKE;
  return kept(was.before, is.before) || kept(was.after, is.after);
}

/** Whether one side, or the rest of the block, says exactly the same. Steps in a guide look alike, so between several nothing less will do. */
function hasExactly(was: Beside, is: Beside): boolean {
  const kept = (a: string, b: string) => wordsOf(a).length >= 3 && isSame(a, b);
  const [block, now] = [inBlock(was), inBlock(is)];
  return (
    kept(was.before, is.before) ||
    kept(was.after, is.after) ||
    (isSame(block.before, now.before) && kept(`${block.before} ${block.after}`, `${now.before} ${now.after}`))
  );
}

/** Where the quoted text is now. `anchor` is the heading it was under. */
export function findQuote<Part extends PostPart>(
  parts: readonly Part[],
  toc: Toc,
  quote: CommentQuote,
  anchor: string | null,
): QuotePlace<Part> {
  const words = plainText(quote.text).trim();
  const all = occurrences(parts, words, quote.before, quote.after);
  if (all.length === 0) return { found: false, why: "gone" };
  const place = ({ part, from, to }: Occurrence<Part>): QuotePlace<Part> => ({ found: true, part, from, to });
  const unclear: QuotePlace<Part> = { found: false, why: "unclear" };

  const same = all.filter((one) => isSame(one.before, quote.before) && isSame(one.after, quote.after));
  // With more of them than before, this can be a copy of the one that was meant.
  if (same.length === 1 && all.length <= quote.count) return place(same[0]!);
  // With fewer, the one that was meant can be what was removed.
  if (same.length === 0 && all.length < quote.count) return unclear;

  const only = all.length === 1;
  const length = wordsOf(words).length;
  if (only && quote.count === 1 && length >= TELLING) return place(all[0]!);

  const kept = only ? hasMostly : hasExactly;
  const left = same.length > 1 ? same : all;
  const beside = left.filter((one) => kept(quote, one));
  const under = left.filter((one) => headingAbove(parts, toc, one.part, one.from) === anchor);
  const both = under.filter((one) => beside.includes(one));
  if (both.length === 1) return place(both[0]!);
  // It moved to another heading, or its heading is gone.
  if (only && beside.length === 1) return place(beside[0]!);
  if (beside.length === 0 && under.length === 1 && length >= TELLING_UNDER_HEADING) return place(under[0]!);
  return unclear;
}
