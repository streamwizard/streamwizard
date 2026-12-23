import type { DocMark } from "../doc";
import { attributeName, BLOCK_NAMES, MARK_NAMES } from "./attributes";
import type { Block } from "./blocks";
import { sameContainers, type AttrChange, type ChangedBlock } from "./diff-docs";

// The comparison in words: "Bold added", "Moved up 3 places", "Heading 2 is
// now heading 3".

export interface ChangeNote {
  text: string;
  /** What it was and is now. "" when there was or is nothing. Left out when `text` says it all. */
  from?: string;
  to?: string;
  /** Written text: show the words that differ, not the whole value twice. */
  prose?: boolean;
}

const UNKNOWN = "Something else changed here";

const lower = (label: string) => label.charAt(0).toLowerCase() + label.slice(1);
const listDepth = (block: Block) => block.containers.filter((container) => container.type === "listItem").length;

/** The container a plain paragraph is named after: a paragraph in a list is a list item. */
function namedAfter(block: Block): number {
  if (block.type !== "paragraph") return -1;
  const innermost = block.containers.length - 1;
  return block.containers[innermost]?.type === "listItem" ? innermost - 1 : innermost;
}

/** "Heading 3", "List item", "Quote", "Code block". */
export function blockName(block: Block): string {
  if (block.type === "heading") return `Heading ${String(block.attrs.level ?? 2)}`;
  switch (block.containers[namedAfter(block)]?.type) {
    case "bulletList":
      return "List item";
    case "orderedList":
      return "Numbered item";
    case "blockquote":
      return "Quote";
    case "callout":
      return "Callout";
    default:
      return BLOCK_NAMES[block.type]?.label ?? "Unknown block";
  }
}

/** Where a block sits, apart from what its name already says. */
function place(block: Block): string[] {
  const named = namedAfter(block);
  return block.containers.filter((container, index) => index !== named && container.type !== "listItem").map((container) => container.type);
}

const placeName = (types: string[]) =>
  types.map((type) => `In a ${lower(BLOCK_NAMES[type]?.label ?? "block")}`).join(", ") || "On its own";

function placeNotes(before: Block, after: Block): ChangeNote[] {
  if (sameContainers(before, after)) return [];
  const was = place(before);
  const now = place(after);
  // A list in a list only: going into the first one is in the name.
  const deeper = listDepth(after) - listDepth(before);
  if (was.join() === now.join())
    // Its new name covers it, unless that didn't change either (an extra level this can't name).
    return blockName(before) === blockName(after) ? [{ text: UNKNOWN }] : [];
  const outsideLists = (types: string[]) => types.filter((type) => type !== "bulletList" && type !== "orderedList").join();
  if (deeper !== 0 && outsideLists(was) === outsideLists(now)) return [{ text: deeper > 0 ? "Indented" : "Moved out a level" }];
  return [{ text: "Place", from: placeName(was), to: placeName(now) }];
}

const hasMark = (marks: DocMark[], type: string) => marks.find((mark) => mark.type === type);
const href = (mark: DocMark | undefined) => String(mark?.attrs?.href ?? "");

function markNotes(was: DocMark[], now: DocMark[]): ChangeNote[] {
  const types = [...new Set([...was, ...now].map((mark) => mark.type))];
  return types.flatMap((type): ChangeNote[] => {
    const before = hasMark(was, type);
    const after = hasMark(now, type);
    if (JSON.stringify(before) === JSON.stringify(after)) return [];
    const name = Object.hasOwn(MARK_NAMES, type) ? MARK_NAMES[type] : undefined;
    if (!name) return [{ text: UNKNOWN }];
    if (type === "link" && href(before) !== href(after)) {
      if (before && after) return [{ text: "Link changed", from: href(before), to: href(after) }];
      return after ? [{ text: `Link added to ${href(after)}` }] : [{ text: `Link removed, it went to ${href(before)}` }];
    }
    if (type === "link" && before?.attrs?.postId !== after?.attrs?.postId)
      return [{ text: `Link goes to another post now, at the same address: ${href(after)}` }];
    if (before && after) return [{ text: UNKNOWN }];
    return [{ text: `${name} ${after ? "added" : "removed"}` }];
  });
}

/** An attribute's value as text. "" when it has none. */
export function attributeText(type: string, name: string, value: unknown): string {
  if (value === null || value === undefined || value === "") return "";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (typeof value === "object") return JSON.stringify(value);
  return attributeName(type, name)?.values?.[String(value)] ?? String(value);
}

function attrNotes({ type, name, from, to }: AttrChange): ChangeNote[] {
  const known = attributeName(type, name);
  if (known?.implied) return name === "assetId" ? [{ text: "Different picture" }] : [];
  return [
    {
      text: known?.label ?? `${UNKNOWN} (${name})`,
      from: attributeText(type, name, from),
      to: attributeText(type, name, to),
      prose: known?.prose,
    },
  ];
}

/** "Moved up 3 places", for a block or a guide section. */
export function movedWords(moved: number): string {
  const places = Math.abs(moved);
  return `Moved ${moved > 0 ? "down" : "up"} ${places} ${places === 1 ? "place" : "places"}`;
}

/** Everything about a changed block that its marked-up text doesn't show. */
export function changeNotes(change: ChangedBlock): ChangeNote[] {
  const { before, after, moved, parts, attrs, boundary } = change;
  const notes: ChangeNote[] = [];
  if (moved !== 0) notes.push({ text: movedWords(moved) });
  const was = blockName(before);
  const now = blockName(after);
  if (was !== now) notes.push({ text: `${was} is now a ${lower(now)}`.replace("a heading", "heading") });
  notes.push(...placeNotes(before, after));
  if (boundary) {
    const container = lower(BLOCK_NAMES[boundary.type]?.label ?? "block");
    notes.push({ text: boundary.now === "split" ? `Starts a new ${container}` : `Joined with the ${container} above` });
  }
  notes.push(...attrs.flatMap(attrNotes));
  for (const part of parts) if (part.kind === "format") notes.push(...markNotes(part.was, part.marks));
  const seen = new Set<string>();
  const unique = notes.filter((note) => {
    const key = JSON.stringify(note);
    return !seen.has(key) && seen.add(key);
  });
  const shown = unique.length > 0 || parts.some((part) => part.kind !== "same") || change.children.some((child) => child.kind !== "same");
  return shown ? unique : [{ text: UNKNOWN }];
}

/** The settings of a block that came or went, with those of the list or callout it sits in. */
export function blockDetails(block: Block): { label: string; text: string }[] {
  return [...block.containers, block].flatMap(({ type, attrs }) => {
    // In the order the editor shows them, then whatever has no name.
    const names = new Set([...Object.keys(BLOCK_NAMES[type]?.attrs ?? {}), ...Object.keys(attrs)]);
    return [...names].flatMap((name) => {
      const known = attributeName(type, name);
      if (known?.implied || !(name in attrs)) return [];
      return [{ label: known?.label ?? name, text: attributeText(type, name, attrs[name]) }];
    });
  });
}

