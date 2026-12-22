"use client";

import { toast } from "sonner";
import { Button } from "@repo/ui";
import { nodeAtPlace, type BlockPlace } from "@/lib/cms/editor/check-place";
import { hasHeaderRow, setHeaderRow } from "@/lib/cms/editor/table-edits";
import { useEditorWorkspace } from "./editor-workspace";
import { useLocked } from "./lockable";

/** Fixes a table the checks found without a header row, wherever in the post it is. */
export function HeaderRowButton({ place }: { place: BlockPlace }) {
  const editor = useEditorWorkspace()?.editors.find((handle) => handle.section === place.section)?.editor;
  const locked = useLocked();
  if (locked || !editor?.isEditable) return null;

  const fix = () => {
    const found = editor.commands.command(({ tr }) => {
      const table = nodeAtPlace(tr.doc, place);
      if (!table || hasHeaderRow(table.node)) return false;
      setHeaderRow(tr, table, true);
      return true;
    });
    if (found) toast.success("The first row is the header now.");
    else toast.error("That table changed. Turn on Header row in the bar above it.");
  };
  return (
    <Button type="button" variant="outline" size="sm" className="mt-1.5 flex h-11 text-foreground md:h-8" onClick={fix}>
      Make the first row the header
    </Button>
  );
}
