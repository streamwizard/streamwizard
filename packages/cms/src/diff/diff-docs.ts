import type { Doc } from "../doc";
import { withoutNewPostIds } from "../post-links";
import { attributeName } from "./attributes";
import { blockText, bodyKey, listBlocks, type Block, type Container } from "./blocks";
import { align, inOrder, toSteps, type Pair } from "./sequence";
import { diffRuns, type TextPart } from "./text";

// What changed between two bodies, block by block. Blocks have no ids, so
// they are matched by what's in them: equal ones first, then the most alike,
// then what is left alone between two that match. Everything that differs in
// a matched pair is listed, so "nothing changed" can be trusted.

export interface AttrChange {
  /** The block or container type the attribute belongs to. */
  type: string;
  name: string;
  from: unknown;
  to: unknown;
}

export interface Boundary {
  /** The kind of container: a list, a quote, a table. */
  type: string;
  /** Started one of its own, or joined the one above. */
  now: "split" | "joined";
}

export interface ChangedBlock {
  kind: "changed";
  before: Block;
  after: Block;
  /** Places it moved down, or up when negative. */
  moved: number;
  parts: TextPart[];
  attrs: AttrChange[];
  boundary: Boundary | null;
  children: BlockChange[];
}

export type BlockChange =
  | { kind: "same"; after: Block }
  | { kind: "added"; after: Block }
  | { kind: "removed"; before: Block }
  | ChangedBlock;

export interface DocDiff {
  changes: BlockChange[];
  /** False only when the two bodies are the same in every way. */
  changed: boolean;
  /** They differ, but none of `changes` says how. Say so instead of nothing. */
  unexplained: boolean;
}

/** Enough words in common to be the same block, rewritten. */
const ALIKE = 0.4;
/** Comparing every pair is quick up to here; above it only blocks near each other are compared. */
const MAX_COMPARISONS = 2_000_000;
/** Two leftovers this short, in the same spot, read as one edit even with no word in common. */
const SHORT = 12;

const TEXT_TYPES = new Set(["paragraph", "heading", "codeBlock"]);
const CELL_TYPES = new Set(["tableCell", "tableHeader"]);
const family = (block: Block) => (TEXT_TYPES.has(block.type) ? "text" : CELL_TYPES.has(block.type) ? "cell" : block.type);

const isBlank = (block: Block) => block.type === "paragraph" && !blockText(block);

/** A block's words as sorted numbers, so two bags of words compare without a lookup. */
function wordBags(ids: Map<string, number>) {
  return (block: Block): Uint32Array => {
    const attrs = [block, ...block.children].flatMap((part) => Object.values(part.attrs));
    const text = [blockText(block), ...attrs.filter((value) => typeof value === "string")].join(" ");
    const words = (text.toLowerCase().match(/[\p{L}\p{N}\p{M}]+/gu) ?? []).map((word) => {
      let id = ids.get(word);
      if (id === undefined) ids.set(word, (id = ids.size));
      return id;
    });
    return Uint32Array.from(words).sort();
  };
}

function sharedWords(a: Uint32Array, b: Uint32Array): number {
  const total = a.length + b.length;
  if (total === 0) return ALIKE;
  if ((2 * Math.min(a.length, b.length)) / total < ALIKE) return 0;
  let shared = 0;
  for (let i = 0, j = 0; i < a.length && j < b.length; ) {
    if (a[i] === b[j]) {
      shared++;
      i++;
      j++;
    } else if (a[i]! < b[j]!) i++;
    else j++;
  }
  return (2 * shared) / total;
}

/** 0 to 1: how much two blocks are the same block. */
function likeness(a: Block, b: Block, wordsA: Uint32Array, wordsB: Uint32Array): number {
  if (family(a) !== family(b)) return 0;
  switch (a.type) {
    case "image":
      if (a.attrs.assetId === b.attrs.assetId) return 1;
      return a.attrs.alt && a.attrs.alt === b.attrs.alt ? 0.8 : 0;
    case "embed":
      return a.attrs.id === b.attrs.id ? 1 : 0;
    case "horizontalRule":
      return 1;
    // One of each per page, so it's the same block however much it changed.
    case "challengeDownload":
    case "challengeQuickStart":
    case "challengeCommands":
    case "challengeSettings":
      return 1;
    default:
      return sharedWords(wordsA, wordsB) - (a.type === b.type ? 0 : 0.01);
  }
}

/** Equal blocks somewhere else in the document, nearest first. Blank lines never moved, one went and one came. */
function matchEqual(a: Block[], b: Block[], gone: Set<number>, came: Set<number>, pairs: Pair[]): void {
  const places = new Map<string, number[]>();
  for (const i of gone) if (!isBlank(a[i]!)) places.set(a[i]!.key, [...(places.get(a[i]!.key) ?? []), i]);
  for (const j of [...came]) {
    const at = places.get(b[j]!.key);
    if (!at?.length) continue;
    const nearest = at.reduce((best, i) => (Math.abs(i - j) < Math.abs(best - j) ? i : best));
    at.splice(at.indexOf(nearest), 1);
    pairs.push([nearest, j]);
    gone.delete(nearest);
    came.delete(j);
  }
}

/** The rest by how alike they are, the best pairs first. */
function matchAlike(a: Block[], b: Block[], gone: Set<number>, came: Set<number>, pairs: Pair[]): void {
  const bag = wordBags(new Map());
  const left = [...gone].filter((i) => !isBlank(a[i]!)).map((i) => ({ i, words: bag(a[i]!) }));
  const right = [...came].filter((j) => !isBlank(b[j]!)).map((j) => ({ j, words: bag(b[j]!) }));
  if (left.length === 0 || right.length === 0) return;
  const reach = Math.ceil(MAX_COMPARISONS / left.length / 2);
  const found: { i: number; j: number; score: number }[] = [];
  left.forEach(({ i, words }, index) => {
    const middle = Math.round((index / left.length) * right.length);
    for (const other of right.slice(Math.max(0, middle - reach), middle + reach)) {
      const score = likeness(a[i]!, b[other.j]!, words, other.words);
      if (score >= ALIKE) found.push({ i, j: other.j, score });
    }
  });
  found.sort((x, y) => y.score - x.score || Math.abs(x.i - x.j) - Math.abs(y.i - y.j));
  for (const { i, j } of found) {
    if (!gone.has(i) || !came.has(j)) continue;
    pairs.push([i, j]);
    gone.delete(i);
    came.delete(j);
  }
}

/**
 * What's left between two blocks that match: one old and one new block there
 * are one edit when they're short or not text. With `byPlace` (the cells of a
 * row) they pair up in order, and what's left at the end came or went.
 */
function matchByPlace(a: Block[], b: Block[], gone: Set<number>, came: Set<number>, pairs: Pair[], byPlace: boolean): void {
  if (gone.size === 0 || came.size === 0) return;
  const goneList = [...gone].sort((x, y) => x - y);
  const cameList = [...came].sort((x, y) => x - y);
  const short = (block: Block) => blockText(block).split(/\s+/).length;
  let from: Pair = [-1, -1];
  for (const to of [...inOrder(pairs), [a.length, b.length] as Pair]) {
    const old = goneList.filter((i) => i > from[0] && i < to[0]);
    const now = cameList.filter((j) => j > from[1] && j < to[1]);
    from = to;
    if (!byPlace && (old.length !== 1 || now.length !== 1)) continue;
    old.slice(0, now.length).forEach((i, index) => {
      const j = now[index]!;
      if (family(a[i]!) !== family(b[j]!)) return;
      if (!byPlace && TEXT_TYPES.has(a[i]!.type) && short(a[i]!) + short(b[j]!) > SHORT) return;
      pairs.push([i, j]);
    });
  }
}

function matchBlocks(a: Block[], b: Block[], byPlace: boolean): Pair[] {
  const pairs = align(
    a.map((block) => block.key),
    b.map((block) => block.key),
  );
  const gone = new Set(a.keys());
  const came = new Set(b.keys());
  for (const [i, j] of pairs) {
    gone.delete(i);
    came.delete(j);
  }
  matchEqual(a, b, gone, came, pairs);
  matchAlike(a, b, gone, came, pairs);
  matchByPlace(a, b, gone, came, pairs, byPlace);
  return pairs;
}

type HasAttrs = Pick<Block, "type" | "attrs">;

function diffAttrs({ type: was, attrs: before }: HasAttrs, { type: now, attrs: after }: HasAttrs): AttrChange[] {
  return [...new Set([...Object.keys(before), ...Object.keys(after)])]
    .filter((name) => JSON.stringify(before[name]) !== JSON.stringify(after[name]))
    .map((name) => {
      const type = name in after ? now : was;
      const missing = attributeName(type, name)?.default;
      return { type, name, from: before[name] ?? missing, to: after[name] ?? missing };
    });
}

export const sameContainers = (a: Block, b: Block): boolean =>
  a.containers.length === b.containers.length && a.containers.every((item, index) => item.type === b.containers[index]!.type);

/**
 * What no single block shows: a list's own settings, reported on the first
 * block that is in it on both sides, and a list cut in two or joined up.
 */
function containerChanges(a: Block[], b: Block[], pairs: Pair[]) {
  const attrs = new Map<number, AttrChange[]>();
  const boundaries = new Map<number, Boundary>();
  const ordered = inOrder(pairs);

  const known = new Set<Container>();
  const orderedB = new Set(ordered.map((pair) => pair[1]));
  for (const [i, j] of [...ordered, ...pairs.filter((pair) => !orderedB.has(pair[1]))]) {
    const now = b[j]!.containers;
    a[i]!.containers.every((was, depth) => {
      const other = now[depth];
      if (!other || other.type !== was.type) return false;
      if (known.has(was) || known.has(other)) return true;
      known.add(was).add(other);
      const changes = diffAttrs(was, other);
      if (changes.length > 0) attrs.set(j, [...(attrs.get(j) ?? []), ...changes]);
      return true;
    });
  }

  const lowest = (list: Block[], from: number, to: number) => {
    let shared = Infinity;
    for (let index = from + 1; index <= to; index++) shared = Math.min(shared, list[index]!.shared);
    return shared;
  };
  let previous: Pair | null = null;
  for (const pair of ordered) {
    const [i, j] = pair;
    const last = previous;
    previous = pair;
    // A block that went into or out of a list says so itself.
    if (!last || !sameContainers(a[i]!, b[j]!) || !sameContainers(a[last[0]]!, b[last[1]]!)) continue;
    const was = lowest(a, last[0], i);
    const now = lowest(b, last[1], j);
    if (was !== now)
      boundaries.set(j, { type: b[j]!.containers[Math.min(was, now)]!.type, now: was > now ? "split" : "joined" });
  }
  return { attrs, boundaries };
}

export function diffBlocks(a: Block[], b: Block[], byPlace = false): BlockChange[] {
  const pairs = matchBlocks(a, b, byPlace);
  const { attrs, boundaries } = containerChanges(a, b, pairs);
  return toSteps(a.length, b.length, pairs).map((step): BlockChange => {
    if (step.kind === "removed") return { kind: "removed", before: a[step.a]! };
    if (step.kind === "added") return { kind: "added", after: b[step.b]! };
    const before = a[step.a]!;
    const after = b[step.b]!;
    const around = attrs.get(step.b) ?? [];
    const boundary = boundaries.get(step.b) ?? null;
    if (before.key === after.key && step.moved === 0 && around.length === 0 && !boundary) return { kind: "same", after };
    return {
      kind: "changed",
      before,
      after,
      moved: step.moved,
      parts: diffRuns(before.runs, after.runs, before.type === "codeBlock"),
      attrs: [...around, ...diffAttrs(before, after)],
      boundary,
      children: before.key === after.key ? [] : diffBlocks(before.children, after.children, after.type === "tableRow"),
    };
  });
}

export function diffDocs(older: Doc, newer: Doc): DocDiff {
  const [before, after] = withoutNewPostIds(older, newer);
  const changes = diffBlocks(listBlocks(before.content), listBlocks(after.content));
  const listed = changes.some((change) => change.kind !== "same");
  const changed = listed || bodyKey(before) !== bodyKey(after);
  return { changes, changed, unexplained: changed && !listed };
}
