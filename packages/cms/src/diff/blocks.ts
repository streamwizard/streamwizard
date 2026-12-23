import type { Doc, DocMark, DocNode } from "../doc";
import { attributeName, LINE_BREAK, ROW_ATTRIBUTES } from "./attributes";
import { marksKey, type TextRun } from "./text";

// A stored body as the list of blocks a reader sees: a paragraph, a list
// item, an image, a table row. Nothing in the document is left out: what a
// block doesn't recognise ends up in its attributes or marks, so it still
// makes two versions differ.

/** A list, quote, callout or table around a block. Two blocks in the same one share the object. */
export interface Container {
  type: string;
  attrs: Record<string, unknown>;
}

export interface Block {
  type: string;
  /** What it sits in, outermost first. */
  containers: Container[];
  /** How many of those it shares with the block before it: 0 means a new list starts here. */
  shared: number;
  attrs: Record<string, unknown>;
  runs: TextRun[];
  /** The cells of a table row, the blocks in a cell, the rows of a challenge block. */
  children: Block[];
  /** Equal keys: nothing to show, apart from where lists start and end and what their settings are. */
  key: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The attributes that say something: sorted, nested ones as "links.modrinth", without empty and default values. */
export function presentAttrs(type: string, attrs: unknown, prefix = ""): Record<string, unknown> {
  if (!isRecord(attrs)) return {};
  const out: Record<string, unknown> = {};
  for (const name of Object.keys(attrs).sort()) {
    const value = attrs[name];
    const full = prefix + name;
    if (isRecord(value)) Object.assign(out, presentAttrs(type, value, `${full}.`));
    else if (value !== null && value !== undefined && value !== "" && value !== attributeName(type, full)?.default)
      out[full] = value;
  }
  return out;
}

function cleanMarks(marks: unknown): DocMark[] {
  if (!Array.isArray(marks)) return [];
  return (marks as DocMark[])
    .map((mark) => {
      const attrs = presentAttrs(mark.type, mark.attrs);
      return Object.keys(attrs).length > 0 ? { type: mark.type, attrs } : { type: mark.type };
    })
    .sort((x, y) => (x.type < y.type ? -1 : 1));
}

function textRuns(nodes: DocNode[]): TextRun[] {
  const runs: TextRun[] = [];
  for (const node of nodes) {
    const run: TextRun =
      node.type === "text"
        ? { text: node.text ?? "", marks: cleanMarks(node.marks) }
        : node.type === LINE_BREAK
          ? { text: "\n", marks: [{ type: LINE_BREAK }] }
          : // An inline node this version doesn't know.
            { text: "\u{FFFC}", marks: [{ type: node.type, attrs: { node } }] };
    const last = runs.at(-1);
    if (last && marksKey(last.marks) === marksKey(run.marks)) last.text += run.text;
    else if (run.text) runs.push(run);
  }
  return runs;
}

const isInline = (node: DocNode) => node.type === "text" || node.type === LINE_BREAK;

/** Lists, quotes, callouts and tables, and anything else that only holds other blocks. */
const isContainer = (node: DocNode) =>
  node.type !== "tableRow" && !!node.content?.length && !node.content.some(isInline);

function toBlock(node: DocNode, containers: Container[], shared: number): Block {
  const rowTypes = ROW_ATTRIBUTES[node.type] ?? {};
  const children: Block[] = [];
  let own = node.attrs ?? {};
  for (const [name, rowType] of Object.entries(rowTypes)) {
    const { [name]: rows, ...rest } = own;
    if (!Array.isArray(rows)) continue;
    own = rest;
    for (const row of rows) children.push(toBlock({ type: rowType, attrs: isRecord(row) ? row : { value: row } }, [], 0));
  }
  let runs: TextRun[] = [];
  if (node.type === "tableRow") {
    for (const cell of node.content ?? []) {
      const block = toBlock({ type: cell.type, attrs: cell.attrs }, [], 0);
      block.children = listBlocks(cell.content ?? []);
      children.push(withKey(block));
    }
  } else runs = textRuns(isInline(node) ? [node] : (node.content ?? []));
  return withKey({ type: node.type, containers, shared, attrs: presentAttrs(node.type, own), runs, children, key: "" });
}

function withKey(block: Block): Block {
  block.key = JSON.stringify([
    block.type,
    block.containers.map((container) => container.type),
    block.attrs,
    block.runs,
    // Where lists start and end inside a cell is part of the cell.
    block.children.map((child) => [child.key, child.shared, child.containers.map((container) => container.attrs)]),
  ]);
  return block;
}

export function listBlocks(nodes: DocNode[]): Block[] {
  const out: Block[] = [];
  let previous: Container[] = [];
  const visit = (node: DocNode, containers: Container[]) => {
    if (isContainer(node)) {
      const inside = [...containers, { type: node.type, attrs: presentAttrs(node.type, node.attrs) }];
      for (const child of node.content ?? []) visit(child, inside);
      return;
    }
    let shared = 0;
    while (shared < containers.length && containers[shared] === previous[shared]) shared++;
    previous = containers;
    out.push(toBlock(node, containers, shared));
  };
  for (const node of nodes) visit(node, []);
  return out;
}

/** Where each block of listBlocks is in the document, as child indexes from the root. */
export function blockPaths(nodes: DocNode[], parent: number[] = []): number[][] {
  return nodes.flatMap((node, index) => {
    const path = [...parent, index];
    return isContainer(node) ? blockPaths(node.content!, path) : [path];
  });
}

/** The text of a block and everything in it. */
export function blockText(block: Block): string {
  return [...block.runs.map((run) => run.text), ...block.children.map(blockText)].join(" ").trim();
}

/**
 * The whole body as one string: equal strings are the same document, however
 * the text is cut into nodes. The last check that a difference isn't missed.
 */
export function bodyKey(doc: Doc): string {
  const plain = (node: DocNode): unknown => {
    const { type, attrs, content, marks, text, ...rest } = node;
    const children: unknown[] = [];
    let run: DocNode[] = [];
    const endRun = () => {
      if (run.length > 0) children.push(textRuns(run));
      run = [];
    };
    for (const child of content ?? []) {
      if (isInline(child)) run.push(child);
      else {
        endRun();
        children.push(plain(child));
      }
    }
    endRun();
    return [type, presentAttrs(type, attrs), children, marks ? cleanMarks(marks) : [], text ?? "", rest];
  };
  return JSON.stringify(doc.content.map(plain));
}
