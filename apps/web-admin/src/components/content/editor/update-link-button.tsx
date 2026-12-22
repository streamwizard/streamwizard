"use client";

import { toast } from "sonner";
import { Button } from "@repo/ui";
import { useEditorWorkspace } from "@/components/content/editor/editor-workspace";
import { useLocked } from "@/components/content/editor/lockable";
import { updateLink } from "@/lib/cms/editor/update-link";

/** Swaps an old address for the new one, everywhere the post links to it. */
export function UpdateLinkButton({ from, to }: { from: string; to: string }) {
  const workspace = useEditorWorkspace();
  const locked = useLocked();
  const editors = workspace?.editors.filter(({ editor }) => editor.isEditable) ?? [];
  if (locked || editors.length === 0) return null;
  const update = () => {
    const changed = editors.filter(({ editor }) => updateLink(editor, from, to));
    if (changed.length > 0) toast.success("Link updated.");
    else toast.error("That link isn't in the text anymore.");
  };
  return (
    <Button type="button" variant="outline" size="sm" className="mt-1.5 flex h-11 md:h-8" onClick={update}>
      Update link
    </Button>
  );
}
