import { describe, expect, it } from "bun:test";
import { NODE_TYPES, sanitizeDoc, type Doc, type DocNode } from "../doc";
import { cell, everyBlock, everyMark, heading, image, list, paragraph, table } from "../__fixtures__/every-block";
import { listBlocks, type Block } from "./blocks";
import { changeNotes } from "./describe";
import { diffDocs, type BlockChange } from "./diff-docs";
import type { TextRun } from "./text";

// Thousands of random edits to a document with one of everything. Whatever
// the edit, the comparison has to say something changed, say what, and keep
// every word of both versions.

const SEED = 677;
const SINGLE_EDITS = 3_000;
const SEVERAL_EDITS = 500;

/** mulberry32: small, and the same numbers on every machine. */
function randomFrom(seed: number) {
  let state = seed;
  const next = () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
  const below = (max: number) => Math.floor(next() * max);
  return { below, pick: <T>(items: readonly T[]): T => items[below(items.length)]! };
}
type Random = ReturnType<typeof randomFrom>;

const clean = (nodes: DocNode[]): Doc => sanitizeDoc({ type: "doc", content: nodes }).doc;

/** The document without the cuts between equal text nodes, which nobody can see. */
function visible(node: DocNode): unknown {
  const content: DocNode[] = [];
  for (const child of node.content ?? []) {
    const last = content.at(-1);
    const marks = (item: DocNode) => JSON.stringify([...(item.marks ?? [])].sort((x, y) => (x.type < y.type ? -1 : 1)));
    if (child.type === "text" && last?.type === "text" && marks(last) === marks(child)) last.text += child.text ?? "";
    else content.push({ ...child });
  }
  return { ...node, marks: [...(node.marks ?? [])].sort((x, y) => (x.type < y.type ? -1 : 1)), content: content.map(visible) };
}
const visibleKey = (doc: Doc) => JSON.stringify(doc.content.map(visible));

interface Place {
  node: DocNode;
  siblings: DocNode[];
  index: number;
  parent: DocNode | null;
}

function places(nodes: DocNode[], parent: DocNode | null = null): Place[] {
  return nodes.flatMap((node, index) => [{ node, siblings: nodes, index, parent }, ...places(node.content ?? [], node)]);
}

const WORDS = ["bitrate", "scene", "camera", "Twitch", "a", "the", "60", "très", "🧙‍♂️", "配信", "\u00a0", "—", "x"];

/** One random edit, in place. Some come out as no change at all, which is a case too. */
const EDITS: Record<string, (all: Place[], random: Random) => void> = {
  text: (all, random) => {
    const { node } = random.pick(all.filter((place) => place.node.type === "text"));
    const at = random.below(node.text!.length + 1);
    const cut = random.below(3) === 0 ? 0 : random.below(12);
    node.text = node.text!.slice(0, at) + (random.below(3) === 0 ? "" : random.pick(WORDS)) + node.text!.slice(at + cut);
  },
  mark: (all, random) => {
    const { node, siblings, index } = random.pick(all.filter((place) => place.node.type === "text"));
    const [from, to] = [random.below(node.text!.length), random.below(node.text!.length) + 1].sort((x, y) => x - y) as [number, number];
    const mark = random.pick(everyMark);
    const marks = node.marks ?? [];
    const toggled = marks.some((item) => item.type === mark.type) ? marks.filter((item) => item.type !== mark.type) : [...marks, mark];
    siblings.splice(
      index,
      1,
      { ...node, text: node.text!.slice(0, from) },
      { ...node, text: node.text!.slice(from, to), marks: toggled },
      { ...node, text: node.text!.slice(to) },
    );
  },
  link: (all, random) => {
    const links = all.filter((place) => place.node.marks?.some((mark) => mark.type === "link"));
    if (links.length > 0) random.pick(links).node.marks = [{ type: "link", attrs: { href: random.pick(["/pricing", "#setup", "https://a.example/"]) } }];
  },
  attribute: (all, random) => {
    const { node } = random.pick(all.filter((place) => Object.keys(place.node.attrs ?? {}).length > 0));
    node.attrs = changeAttrs(node.attrs!, random);
  },
  remove: (all, random) => {
    const { siblings, index } = random.pick(all);
    siblings.splice(index, 1);
  },
  add: (all, random) => {
    const { siblings, index } = random.pick(all);
    const extra = [paragraph(random.pick(WORDS)), paragraph(), { type: "hardBreak" }, cell("4K"), ...list("bulletList", "New").content!, ...everyBlock()];
    siblings.splice(index + random.below(2), 0, random.pick(extra));
  },
  move: (all, random) => {
    const { siblings, index } = random.pick(all);
    siblings.splice(random.below(siblings.length), 0, ...siblings.splice(index, 1));
  },
  moveElsewhere: (all, random) => {
    const from = random.pick(all);
    const to = random.pick(all.filter((place) => place.parent?.type === from.parent?.type && !places([from.node]).some((inner) => inner.node === place.node)));
    if (!to) return;
    const [node] = from.siblings.splice(from.index, 1);
    to.siblings.splice(to.index, 0, node!);
  },
  wrap: (all, random) => {
    const { node, siblings, index } = random.pick(all.filter((place) => place.parent?.type !== "tableRow"));
    const inner = [node];
    siblings[index] = random.pick([
      { type: "blockquote", content: inner },
      { type: "callout", attrs: { variant: "warning" }, content: inner },
      list("bulletList", inner),
      list("orderedList", inner),
    ]);
  },
  unwrap: (all, random) => {
    const { node, siblings, index } = random.pick(all.filter((place) => place.node.content));
    siblings.splice(index, 1, ...node.content!);
  },
  retype: (all, random) => {
    const { node } = random.pick(all.filter((place) => place.node.type !== "text"));
    node.type = random.pick(NODE_TYPES);
    if (node.type === "heading") node.attrs = { ...node.attrs, level: 2 + random.below(3) };
  },
  /** One list, quote, table, cell or paragraph cut in two. */
  split: (all, random) => {
    const { node, siblings, index } = random.pick(all.filter((place) => (place.node.content?.length ?? 0) > 1));
    const at = 1 + random.below(node.content!.length - 1);
    siblings.splice(index, 1, { ...node, content: node.content!.slice(0, at) }, { ...node, content: node.content!.slice(at) });
  },
  join: (all, random) => {
    const pairs = all.filter(({ node, siblings, index }) => node.content && siblings[index + 1]?.type === node.type);
    if (pairs.length === 0) return;
    const { node, siblings, index } = random.pick(pairs);
    node.content!.push(...(siblings.splice(index + 1, 1)[0]!.content ?? []));
  },
};

/** Another value somewhere in the attributes: a text, a number, a choice, a row added, dropped or moved. */
function changeAttrs(attrs: Record<string, unknown>, random: Random): Record<string, unknown> {
  const name = random.pick(Object.keys(attrs));
  return { ...attrs, [name]: changeValue(name, attrs[name], random) };
}

const CHOICES: Record<string, unknown[]> = {
  level: [2, 3, 4],
  align: ["left", "right", null],
  variant: ["info", "tip", "warning"],
  provider: ["youtube", "twitch_clip"],
  loader: ["paper", "fabric"],
  language: ["json", "bash", null],
  assetId: ["11111111-2222-4333-8444-555555555555"],
  minecraftVersion: ["1.21.4", ""],
  modrinth: ["https://modrinth.com/plugin/other", ""],
};

function changeValue(name: string, value: unknown, random: Random): unknown {
  if (CHOICES[name]) return random.pick(CHOICES[name]);
  if (Array.isArray(value)) {
    const rows = [...(value as unknown[])];
    const index = random.below(rows.length);
    const edit = random.below(4);
    if (edit === 0) rows.splice(index, 1);
    else if (edit === 1) rows.splice(index, 0, rows[random.below(rows.length)]);
    else if (edit === 2) rows.push(...rows.splice(index, 1));
    else if (rows.length > 0) rows[index] = changeAttrs(rows[index] as Record<string, unknown>, random);
    return rows;
  }
  if (typeof value === "object" && value !== null) return changeAttrs(value as Record<string, unknown>, random);
  if (typeof value === "number") return value + 1 + random.below(5);
  if (typeof value === "boolean") return !value;
  return random.below(4) === 0 ? "" : `${String(value ?? "")}${random.pick(WORDS)}`;
}

const runsText = (runs: TextRun[]) => runs.map((run) => run.text).join("");
const blockText = (block: Block): string => [runsText(block.runs), ...block.children.map(blockText)].join("|");

/** Checks one level of the comparison, and what's inside its blocks. */
function check(changes: BlockChange[], before: Block[], after: Block[]): void {
  const oldBlocks = changes.flatMap((change) => (change.kind === "removed" || change.kind === "changed" ? [change.before] : []));
  const newBlocks = changes.flatMap((change) => (change.kind === "removed" ? [] : [change.after]));
  // Each new block once, in order. Each old one once: shown as it was, or the same as a new one.
  expect(newBlocks.map((block) => block.key).join("\n")).toBe(after.map((block) => block.key).join("\n"));
  const same = changes.flatMap((change) => (change.kind === "same" ? [blockText(change.after)] : []));
  expect([...oldBlocks.map(blockText), ...same].sort().join("\n")).toBe(before.map(blockText).sort().join("\n"));

  for (const change of changes) {
    if (change.kind !== "changed") continue;
    const side = (skip: string) => runsText(change.parts.filter((part) => part.kind !== skip));
    expect([side("added"), side("removed")]).toEqual([runsText(change.before.runs), runsText(change.after.runs)]);
    const notes = changeNotes(change).map((note) => note.text);
    expect(notes.filter((note) => note.startsWith("Something else"))).toEqual([]);
    if (change.children.length > 0) check(change.children, change.before.children, change.after.children);
  }
}

/** One of everything, plus what repeats: equal rows, empty cells, a list in a cell. */
const START: DocNode[] = [
  ...everyBlock(),
  heading(3, "Check the picture"),
  image({ alt: "A webcam" }),
  table(["a", "b"], ["a", "b"], ["", ""]),
  {
    type: "table",
    content: [{ type: "tableRow", content: [{ ...cell(""), content: [list("bulletList", "Mic", "Camera"), list("orderedList", "Plug in")] }] }],
  },
];

function run(times: number, edits: () => number, random: Random) {
  const before = clean(START);
  const beforeKey = visibleKey(before);
  let changed = 0;
  for (let round = 0; round < times; round++) {
    const next = structuredClone(before.content);
    const done: string[] = [];
    for (let count = edits(); count > 0; count--) {
      const edit = random.pick(Object.keys(EDITS));
      done.push(edit);
      if (next.length > 0) EDITS[edit]!(places(next), random);
    }
    const after = clean(next);
    const isSame = beforeKey === visibleKey(after);
    const diff = diffDocs(before, after);
    try {
      expect(diff).toMatchObject({ changed: !isSame, unexplained: false });
      check(diff.changes, listBlocks(before.content), listBlocks(after.content));
    } catch (error) {
      throw new Error(`Round ${round} (${done.join(", ")})\n${JSON.stringify(after.content)}`, { cause: error });
    }
    if (!isSame) changed++;
  }
  return changed;
}

describe("random edits", () => {
  it(`misses none of ${SINGLE_EDITS} single edits`, () => {
    const random = randomFrom(SEED);
    expect(run(SINGLE_EDITS, () => 1, random)).toBeGreaterThan(SINGLE_EDITS / 2);
  }, 30_000);

  it(`keeps every word through ${SEVERAL_EDITS} rounds of several edits`, () => {
    const random = randomFrom(SEED + 1);
    expect(run(SEVERAL_EDITS, () => 2 + random.below(8), random)).toBeGreaterThan(SEVERAL_EDITS / 2);
  }, 30_000);
});
