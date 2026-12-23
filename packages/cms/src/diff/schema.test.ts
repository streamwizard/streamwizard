import { describe, expect, it } from "bun:test";
import { MARK_TYPES, NODE_TYPES, sanitizeDoc, walk, type Doc, type DocNode } from "../doc";
import { everyBlock, everyMark, text } from "../__fixtures__/every-block";
import { attributeName, BLOCK_NAMES, LINE_BREAK, MARK_NAMES, ROW_ATTRIBUTES } from "./attributes";
import type { BlockChange } from "./diff-docs";
import { diffDocs } from "./diff-docs";
import { changeNotes, type ChangeNote } from "./describe";

// A block, mark or attribute the sanitizer lets through but the comparison
// has no name for fails here: name it in attributes.ts and fill it in in
// __fixtures__/every-block.ts.

const doc = (...content: DocNode[]): Doc => ({ type: "doc", content });

/** Passes a value through and notes every property somebody reads from it: "links.modrinth", "steps[].title". */
function watch<T>(value: T, path: string, read: Set<string>): T {
  if (typeof value !== "object" || value === null) return value;
  return new Proxy(value, {
    get(target, key) {
      const inner = Reflect.get(target, key) as unknown;
      if (typeof key !== "string" || (Array.isArray(target) && !/^\d+$/.test(key))) return inner;
      const full = Array.isArray(target) ? `${path}[]` : path ? `${path}.${key}` : key;
      if (!Array.isArray(target)) read.add(full);
      return watch(inner, full, read);
    },
  });
}

/** What the sanitizer reads from each block's attributes, by node type. */
function attributesRead(): Map<string, Set<string>> {
  const reads = new Map<string, Set<string>>();
  const wrap = (node: DocNode): DocNode => {
    const read = reads.get(node.type) ?? new Set<string>();
    reads.set(node.type, read);
    return {
      ...node,
      ...(node.type === "text" ? {} : { attrs: watch(node.attrs ?? {}, "", read) }),
      ...(node.content ? { content: node.content.map(wrap) } : {}),
    };
  };
  expect(sanitizeDoc(doc(...everyBlock().map(wrap))).issues).toEqual([]);
  return reads;
}

/** The names the comparison would look up for one path the sanitizer read. */
function named(type: string, path: string): boolean {
  const row = /^(\w+)(?:\[\]\.(.+))?$/.exec(path);
  const rowType = row && ROW_ATTRIBUTES[type]?.[row[1]!];
  if (rowType) return row[2] === undefined || !!attributeName(rowType, row[2]);
  const isGroup = Object.keys(BLOCK_NAMES[type]?.attrs ?? {}).some((name) => name.startsWith(`${path}.`));
  return isGroup || !!attributeName(type, path);
}

describe("the comparison knows the whole schema", () => {
  const reads = attributesRead();

  it("has every block and mark in the filled-in document", () => {
    expect([...reads.keys()].sort()).toEqual([...NODE_TYPES].sort());
    expect(everyMark.map((mark) => mark.type).sort()).toEqual([...MARK_TYPES].sort());
  });

  it("names every block and mark", () => {
    const inline = ["text", LINE_BREAK];
    expect(NODE_TYPES.filter((type) => !inline.includes(type) && !BLOCK_NAMES[type])).toEqual([]);
    expect([...MARK_TYPES, LINE_BREAK].filter((type) => !MARK_NAMES[type])).toEqual([]);
  });

  it("names every attribute the sanitizer keeps", () => {
    const missing = [...reads].flatMap(([type, paths]) => [...paths].filter((path) => !named(type, path)).map((path) => `${type}.${path}`));
    expect(missing).toEqual([]);
    // The watcher saw something: an empty list would pass anything.
    expect(reads.get("image")!.has("caption")).toBe(true);
    expect(reads.get("challengeSettings")!.has("settings[].config_key")).toBe(true);
  });

  it("keeps every attribute in the filled-in document, so each one is tried below", () => {
    const filled = doc(...everyBlock());
    const kept = sanitizeDoc(filled).doc;
    for (const [type, paths] of reads)
      for (const path of paths) {
        const values: unknown[] = [];
        walk(kept, (node) => node.type === type && values.push(...valuesAt(node.attrs, path)));
        expect(`${type}.${path}: ${values.some((value) => value !== undefined)}`).toBe(`${type}.${path}: true`);
      }
  });

  it("knows all a mark can carry is where a link goes", () => {
    const read = new Set<string>();
    const marks = everyMark.map((mark) => ({ type: mark.type, attrs: watch(mark.attrs ?? {}, mark.type, read) }));
    sanitizeDoc(doc({ type: "paragraph", content: [text("words", ...marks)] }));
    expect([...read]).toEqual(["link.href", "link.postId"]);
  });
});

function valuesAt(value: unknown, path: string): unknown[] {
  return path.split(".").reduce<unknown[]>(
    (values, step) => {
      const name = step.replace("[]", "");
      const next = values.map((item) => (item as Record<string, unknown> | undefined)?.[name]);
      return step.endsWith("[]") ? next.flat() : next;
    },
    [value],
  );
}

const allNotes = (changes: BlockChange[]): ChangeNote[] =>
  changes.flatMap((change) => (change.kind === "changed" ? [...changeNotes(change), ...allNotes(change.children)] : []));

describe("each attribute on its own", () => {
  const before = sanitizeDoc(doc(...everyBlock())).doc;
  const paths: { path: (string | number)[]; label: string }[] = [];
  const collect = (value: unknown, path: (string | number)[], label: string) => {
    if (typeof value === "object" && value !== null)
      for (const [key, inner] of Object.entries(value)) collect(inner, [...path, key], label);
    else paths.push({ path, label: `${label} ${path.slice(path.lastIndexOf("attrs") + 1).join(".")}` });
  };
  const visit = (nodes: DocNode[], path: (string | number)[]) =>
    nodes.forEach((node, index) => {
      if (node.attrs) collect(node.attrs, [...path, index, "attrs"], node.type);
      visit(node.content ?? [], [...path, index, "content"]);
    });
  visit(before.content, ["content"]);

  for (const { path, label } of paths)
    it(`shows a change to ${label}`, () => {
      const after = structuredClone(before);
      const parent = path.slice(0, -1).reduce<unknown>((value, key) => (value as Record<string, unknown>)[key], after);
      const key = path.at(-1)!;
      const holder = parent as Record<string, unknown>;
      const value = holder[key];
      holder[key] = typeof value === "number" ? value + 1 : typeof value === "boolean" ? !value : `${String(value)}x`;
      const diff = diffDocs(before, after);
      expect(diff.unexplained).toBe(false);
      expect(diff.changes.filter((change) => change.kind !== "same")).toHaveLength(1);
      const notes = allNotes(diff.changes);
      expect(notes.length).toBeGreaterThan(0);
      expect(notes.map((note) => note.text).join()).not.toContain("Something else");
    });
});

describe("what the schema doesn't have", () => {
  it("still shows, as something else", () => {
    const p = { type: "paragraph", content: [text("Same words")] };
    const cases: [DocNode, DocNode][] = [
      [p, { ...p, attrs: { tone: "loud" } }],
      [p, { type: "paragraph", content: [text("Same words", { type: "highlight" })] }],
      [p, { type: "paragraph", content: [text("Same words"), { type: "mention", attrs: { id: "1" } }] }],
      [
        { type: "poll", attrs: { question: "A?" } },
        { type: "poll", attrs: { question: "B?" } },
      ],
      [
        { type: "columns", attrs: { count: 2 }, content: [p] },
        { type: "columns", attrs: { count: 3 }, content: [p] },
      ],
    ];
    for (const [before, after] of cases) {
      const diff = diffDocs(doc(before), doc(after));
      expect(diff.changed).toBe(true);
      expect(diff.unexplained).toBe(false);
    }
    const other = diffDocs(doc(p), doc({ ...p, marks: [{ type: "bold" }] }));
    expect(other).toMatchObject({ changed: true, unexplained: true });
  });
});
