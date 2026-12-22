import { afterAll, expect, test } from "bun:test";
import { Editor } from "@tiptap/core";
import { cmsExtensions } from "@/components/content/editor/blocks/extensions";
import { installDom } from "@/lib/test-dom";
import { deleteTable, editTable, hasHeaderRow, setHeaderRow, tableAround, tableAtPath } from "./table-edits";

const dom = await installDom();
afterAll(() => dom.restore());

const paragraph = (text: string) => ({ type: "paragraph", content: [{ type: "text", text }] });

/** "A B / c d": a row per line, capitals are header cells. The caret goes in the cell with `caret`. */
function open(rows: string, caret: string) {
  const editor = new Editor({
    element: document.createElement("div"),
    extensions: cmsExtensions(""),
    content: {
      type: "doc",
      content: [
        paragraph("before"),
        {
          type: "table",
          content: rows.split(" / ").map((row) => ({
            type: "tableRow",
            content: row.split(" ").map((text) => ({
              type: text === text.toUpperCase() ? "tableHeader" : "tableCell",
              content: [paragraph(text)],
            })),
          })),
        },
        paragraph("after"),
      ],
    },
  });
  editor.state.doc.descendants((node, pos) => {
    if (node.isText && node.text === caret) editor.commands.setTextSelection(pos + 1);
  });
  return editor;
}

/** The table again: H is an empty header cell, - an empty other one, and * marks a header cell with text. */
function show(editor: Editor): string {
  const table = editor.state.doc.children.find((node) => node.type.name === "table");
  if (!table) return "no table";
  return table.children
    .map((row) =>
      row.children
        .map((cell) => {
          const header = cell.type.name === "tableHeader";
          return cell.textContent ? cell.textContent + (header ? "*" : "") : header ? "H" : "-";
        })
        .join(" "),
    )
    .join(" / ");
}

test("adds and deletes rows and columns around the caret", () => {
  const after = (edit: Parameters<typeof editTable>[1]) => {
    const editor = open("A B / c d", "c");
    editTable(editor, edit);
    return show(editor);
  };
  expect(after("rowAbove")).toBe("A* B* / - - / c d");
  expect(after("rowBelow")).toBe("A* B* / c d / - -");
  expect(after("deleteRow")).toBe("A* B*");
  expect(after("columnLeft")).toBe("H A* B* / - c d");
  expect(after("columnRight")).toBe("A* H B* / c - d");
  expect(after("deleteColumn")).toBe("B* / d");
});

test("the first row stays the header when a row goes above it or it is deleted", () => {
  const above = open("A B / c d", "A");
  editTable(above, "rowAbove");
  expect(show(above)).toBe("H H / A B / c d");
  above.commands.undo();
  expect(show(above)).toBe("A* B* / c d");

  const gone = open("A B / c d", "A");
  editTable(gone, "deleteRow");
  expect(show(gone)).toBe("c* d*");
});

test("a table without a header doesn't get one by itself", () => {
  const editor = open("a b / c d", "a");
  editTable(editor, "rowAbove");
  expect(show(editor)).toBe("- - / a b / c d");
});

test("deleting the only row or column deletes the table, and says so", () => {
  for (const [rows, edit] of [
    ["a b", "deleteRow"],
    ["a / c", "deleteColumn"],
  ] as const) {
    const editor = open(rows, "a");
    expect(editTable(editor, edit)).toBe(true);
    expect(show(editor)).toBe("no table");
  }
  expect(editTable(open("a b / c d", "a"), "deleteRow")).toBe(false);
});

test("undo brings back a deleted table, and only that", () => {
  const editor = open("a b / c d", "a");
  editor.commands.insertContent("!");
  deleteTable(editor);
  expect(show(editor)).toBe("no table");
  editor.commands.undo();
  expect(show(editor)).toBe("a! b / c d");
});

test("the header row turns on and off, also in a table of one row", () => {
  const editor = open("a b", "a");
  const flip = (on: boolean) =>
    editor.commands.command(({ tr }) => {
      setHeaderRow(tr, tableAround(tr.selection.$from)!, on);
      return true;
    });
  flip(true);
  expect(show(editor)).toBe("a* b*");
  expect(hasHeaderRow(tableAround(editor.state.selection.$from)!.node)).toBe(true);
  flip(false);
  expect(show(editor)).toBe("a b");
});

test("finds a table by the path the checks give, and nothing else there", () => {
  const { doc } = open("a b", "a").state;
  expect(tableAtPath(doc, [1])?.pos).toBe(8);
  expect(doc.nodeAt(8)?.type.name).toBe("table");
  expect(tableAtPath(doc, [0])).toBeNull();
  expect(tableAtPath(doc, [9])).toBeNull();
});
