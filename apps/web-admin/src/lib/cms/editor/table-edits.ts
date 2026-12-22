import type { Editor } from "@tiptap/core";
import { closeHistory } from "@tiptap/pm/history";
import type { Node as PMNode, ResolvedPos } from "@tiptap/pm/model";
import type { Transaction } from "@tiptap/pm/state";
import { isInTable, selectedRect } from "@tiptap/pm/tables";

// What the bar above a table does. The header row is a setting of the table:
// when it is on, whichever row is first is the header, also after a row was
// added above it or the header itself was deleted.

export interface TablePlace {
  node: PMNode;
  pos: number;
}

export type TableEdit = "rowAbove" | "rowBelow" | "deleteRow" | "columnLeft" | "columnRight" | "deleteColumn";

/** The table around a position, or null. */
export function tableAround($pos: ResolvedPos): TablePlace | null {
  for (let depth = $pos.depth; depth > 0; depth--) {
    const node = $pos.node(depth);
    if (node.type.name === "table") return { node, pos: $pos.before(depth) };
  }
  return null;
}

/** The table at a list of child indexes, which is how the publish checks name a place. */
export function tableAtPath(doc: PMNode, path: readonly number[]): TablePlace | null {
  let node = doc;
  // Where the content of `node` starts.
  let start = 0;
  let pos = 0;
  for (const index of path) {
    if (index >= node.childCount) return null;
    pos = start;
    for (let before = 0; before < index; before++) pos += node.child(before).nodeSize;
    node = node.child(index);
    start = pos + 1;
  }
  return node.type.name === "table" ? { node, pos } : null;
}

const isHeader = (row: PMNode) => row.children.every((cell) => cell.type.name === "tableHeader");

export function hasHeaderRow(table: PMNode): boolean {
  return table.firstChild !== null && isHeader(table.firstChild);
}

function setRow(tr: Transaction, { node: table, pos }: TablePlace, index: number, header: boolean) {
  const type = table.type.schema.nodes[header ? "tableHeader" : "tableCell"]!;
  let at = pos + 1;
  for (let before = 0; before < index; before++) at += table.child(before).nodeSize;
  // Changing a cell's type leaves its size alone, so the positions stay right.
  table.child(index).forEach((cell, offset) => {
    if (cell.type !== type) tr.setNodeMarkup(at + 1 + offset, type, cell.attrs);
  });
}

export function setHeaderRow(tr: Transaction, table: TablePlace, on: boolean): void {
  setRow(tr, table, 0, on);
}

/** How many rows and columns the caret or the selected cells are in, or null outside a table. */
export function selectedCells(editor: Editor): { rows: number; columns: number } | null {
  if (!isInTable(editor.state)) return null;
  const { top, bottom, left, right } = selectedRect(editor.state);
  return { rows: bottom - top, columns: right - left };
}

/** Deletes the table the caret is in, as a step of its own in the history. */
export function deleteTable(editor: Editor): boolean {
  return editor
    .chain()
    .focus()
    .command(({ tr }) => !!closeHistory(tr))
    .deleteTable()
    .run();
}

/** Returns true when the whole table went with it: it was the last row or column. */
export function editTable(editor: Editor, edit: TableEdit): boolean {
  const before = tableAround(editor.state.selection.$from);
  if (!before) return false;
  const { top, bottom, left, right, map } = selectedRect(editor.state);
  if ((edit === "deleteRow" && bottom - top === map.height) || (edit === "deleteColumn" && right - left === map.width))
    return deleteTable(editor);

  const chain = editor.chain().focus();
  const edited = {
    rowAbove: () => chain.addRowBefore(),
    rowBelow: () => chain.addRowAfter(),
    deleteRow: () => chain.deleteRow(),
    columnLeft: () => chain.addColumnBefore(),
    columnRight: () => chain.addColumnAfter(),
    deleteColumn: () => chain.deleteColumn(),
  }[edit]();
  const headerRow = hasHeaderRow(before.node);
  edited
    .command(({ tr }) => {
      const node = tr.doc.nodeAt(before.pos);
      if (!headerRow || !node) return true;
      const table = { node, pos: before.pos };
      setHeaderRow(tr, table, true);
      if (edit === "rowAbove" && top === 0) setRow(tr, table, 1, false);
      return true;
    })
    .run();
  return false;
}
