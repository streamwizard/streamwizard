"use client";

import { useId, useMemo, useState } from "react";
import type { Editor } from "@tiptap/react";
import { toast } from "sonner";
import { normaliseHref } from "@repo/cms";
import { Button, Input } from "@repo/ui";
import {
  ResponsiveDialog,
  ResponsiveDialogContent,
  ResponsiveDialogDescription,
  ResponsiveDialogFooter,
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
} from "@/components/shared/responsive-dialog";
import { useEditorWorkspace } from "@/components/content/editor/editor-workspace";
import { FormField } from "@/components/content/form-field";
import { looksLikeAddress, matchTargets } from "@/lib/cms/editor/links";
import { insertLink, linkPlace, removeLink, setLink } from "@/lib/cms/editor/link-edits";
import { cn } from "@/lib/utils";

/** Makes the selected words a link, changes the link the caret is in, or adds one with its own text. */
export function LinkDialog({ editor, onClose }: { editor: Editor; onClose: () => void }) {
  const targets = useEditorWorkspace()?.linkTargets;
  const uid = useId();
  const [place] = useState(() => linkPlace(editor.state));
  const [href, setHref] = useState(place.href ?? "");
  const [text, setText] = useState("");
  const query = href.trim();
  const searching = query !== "" && !looksLikeAddress(query);
  const matches = useMemo(() => (searching ? matchTargets(targets ?? [], query) : []), [searching, query, targets]);

  const link = (typed: string, title?: string) => {
    const clean = normaliseHref(typed);
    if (!clean) return void toast.error("Use a full https:// link, an email address, a site link like /pricing, or #section.");
    if (place.needsText) insertLink(editor, clean, text.trim() || title || typed);
    else setLink(editor, clean);
    onClose();
  };
  // Words that match a page link to it; anything else is taken as typed.
  const apply = () => {
    if (searching && matches[0]) return link(matches[0].href, matches[0].label);
    if (query) return link(query);
    if (place.href !== null) removeLink(editor);
    onClose();
  };

  return (
    <ResponsiveDialog open onOpenChange={(open) => !open && onClose()}>
      <ResponsiveDialogContent
        className="sm:max-w-md"
        onCloseAutoFocus={(event) => {
          // Back to the text, also when this was opened from the bar under a link, which is gone by now.
          event.preventDefault();
          editor.commands.focus(null, { scrollIntoView: false });
        }}
      >
        <ResponsiveDialogHeader>
          <ResponsiveDialogTitle>{place.href === null ? "Add link" : "Edit link"}</ResponsiveDialogTitle>
          <ResponsiveDialogDescription>
            Search your posts and guides, or paste a link.
            {place.href !== null && " Leave it empty to remove the link."}
          </ResponsiveDialogDescription>
        </ResponsiveDialogHeader>
        <form
          id={`${uid}-form`}
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            apply();
          }}
        >
          <FormField label="Link to" htmlFor={`${uid}-href`} hint="A title, https://…, name@site.com, /pricing or #a-heading">
            <Input
              id={`${uid}-href`}
              value={href}
              autoFocus
              autoComplete="off"
              role="combobox"
              aria-expanded={matches.length > 0}
              aria-controls={`${uid}-matches`}
              onChange={(event) => setHref(event.target.value)}
            />
          </FormField>
          {searching && (
            <ul id={`${uid}-matches`} role="listbox" aria-label="Matching pages" className="-mx-1 space-y-0.5">
              {matches.length === 0 ? (
                <li className="px-2 py-1.5 text-sm text-muted-foreground">Nothing matches. Paste a full link instead.</li>
              ) : (
                matches.map((target, index) => (
                  <li key={target.href} role="option" aria-selected={index === 0}>
                    <button
                      type="button"
                      onClick={() => link(target.href, target.label)}
                      className={cn(
                        "flex w-full items-baseline justify-between gap-3 rounded-md px-2 py-1.5 text-left text-sm hover:bg-muted",
                        index === 0 && "bg-muted/60",
                      )}
                    >
                      <span className="min-w-0 truncate">{target.label}</span>
                      <span className="shrink-0 text-xs text-muted-foreground">{target.hint}</span>
                    </button>
                  </li>
                ))
              )}
            </ul>
          )}
          {place.needsText && (
            <FormField label="Text to show" htmlFor={`${uid}-text`} hint="Leave it empty to use the page's title or the address.">
              <Input
                id={`${uid}-text`}
                value={text}
                autoComplete="off"
                placeholder={searching ? matches[0]?.label : query}
                onChange={(event) => setText(event.target.value)}
              />
            </FormField>
          )}
        </form>
        <ResponsiveDialogFooter>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form={`${uid}-form`}>
            Apply
          </Button>
        </ResponsiveDialogFooter>
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  );
}
