"use client";

import { useRef } from "react";
import { useEditorState, type Editor } from "@tiptap/react";
import { ChevronDown, Trash2 } from "lucide-react";
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@repo/ui";
import {
  deleteTable,
  editTable,
  hasHeaderRow,
  selectedCells,
  setHeaderRow,
  tableAround,
  type TableEdit,
} from "@/lib/cms/editor/table-edits";
import { FloatingBar } from "./floating-bar";
import { offerUndo } from "./undo-toast";

const BUTTON = "h-11 gap-1 px-2.5 md:h-8";

interface Choice {
  edit: TableEdit;
  label: string;
}

/** "Row" and "Column": two to add one, and one to delete. */
function EditMenu({
  label,
  add,
  remove,
  onEdit,
  onDone,
}: {
  label: string;
  add: Choice[];
  remove: Choice;
  onEdit: (edit: TableEdit) => void;
  /** Puts the caret back in the table. */
  onDone: () => void;
}) {
  const picked = useRef(false);
  const item = ({ edit, label: text }: Choice, destructive = false) => (
    <DropdownMenuItem
      key={edit}
      variant={destructive ? "destructive" : "default"}
      className="min-h-11 md:min-h-8"
      onSelect={() => {
        picked.current = true;
        onEdit(edit);
      }}
    >
      {text}
    </DropdownMenuItem>
  );
  return (
    <DropdownMenu onOpenChange={(open) => open && (picked.current = false)}>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="ghost" size="sm" className={BUTTON}>
          {label}
          <ChevronDown className="size-4 opacity-60" aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        onCloseAutoFocus={(event) => {
          // Closed without picking anything: back to the button, as menus do.
          if (!picked.current) return;
          event.preventDefault();
          onDone();
        }}
      >
        {add.map((choice) => item(choice))}
        <DropdownMenuSeparator />
        {item(remove, true)}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const many = (count: number, one: string) => (count > 1 ? `Delete ${count} ${one}s` : `Delete ${one}`);

/** Above the table the caret is in. */
export function TableBar({ editor }: { editor: Editor }) {
  const table = useEditorState({
    editor,
    selector: ({ editor: e }) => {
      const cells = selectedCells(e);
      const place = cells && tableAround(e.state.selection.$from);
      return place && { ...cells, pos: place.pos, header: hasHeaderRow(place.node) };
    },
  });
  if (!table) return null;

  const deleted = () => offerUndo(editor, "Table deleted.");
  const edit = (what: TableEdit) => editTable(editor, what) && deleted();
  const focus = () => editor.commands.focus(null, { scrollIntoView: false });
  const toggleHeader = () =>
    editor
      .chain()
      .focus()
      .command(({ tr }) => {
        const node = tr.doc.nodeAt(table.pos);
        if (node) setHeaderRow(tr, { node, pos: table.pos }, !table.header);
        return true;
      })
      .run();

  return (
    <FloatingBar
      editor={editor}
      label="Table"
      placement="top-start"
      anchor={() => editor.view.nodeDOM(table.pos) as Element | null}
    >
      <EditMenu
        label="Row"
        add={[
          { edit: "rowAbove", label: "Add row above" },
          { edit: "rowBelow", label: "Add row below" },
        ]}
        remove={{ edit: "deleteRow", label: many(table.rows, "row") }}
        onEdit={edit}
        onDone={focus}
      />
      <EditMenu
        label="Column"
        add={[
          { edit: "columnLeft", label: "Add column left" },
          { edit: "columnRight", label: "Add column right" },
        ]}
        remove={{ edit: "deleteColumn", label: many(table.columns, "column") }}
        onEdit={edit}
        onDone={focus}
      />
      <Button
        type="button"
        variant={table.header ? "secondary" : "ghost"}
        size="sm"
        className={BUTTON}
        aria-pressed={table.header}
        onMouseDown={(event) => event.preventDefault()}
        onClick={toggleHeader}
      >
        Header row
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className="size-11 md:size-8"
        aria-label="Delete table"
        title="Delete table"
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => deleteTable(editor) && deleted()}
      >
        <Trash2 className="size-4" aria-hidden />
      </Button>
    </FloatingBar>
  );
}
