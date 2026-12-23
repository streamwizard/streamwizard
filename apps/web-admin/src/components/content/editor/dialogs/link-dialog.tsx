"use client";

import { useEffect, useId, useMemo, useState } from "react";
import type { Editor } from "@tiptap/react";
import { toast } from "sonner";
import { normaliseHref, type PostLink } from "@repo/cms";
import { Button, Input } from "@repo/ui";
import {
  ResponsiveDialog,
  ResponsiveDialogContent,
  ResponsiveDialogDescription,
  ResponsiveDialogFooter,
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
} from "@/components/shared/responsive-dialog";
import { useLinkTargets } from "@/components/content/editor/editor-workspace";
import { FormField } from "@/components/content/form-field";
import { currentHref, linkToAddress, looksLikeAddress, matchTargets, type LinkTarget } from "@/lib/cms/editor/links";
import { insertLink, linkPlace, removeLink, setLink } from "@/lib/cms/editor/link-edits";
import { cn } from "@/lib/utils";
import { focusText } from "@/components/content/editor/toolbar/focus-text";

/** Makes the selected words a link, changes the link the caret is in, or adds one with its own text. */
export function LinkDialog({ editor, onClose }: { editor: Editor; onClose: () => void }) {
  const targets = useLinkTargets();
  const uid = useId();
  const [place] = useState(() => linkPlace(editor.state));
  const [current] = useState(() => (place.href === null ? "" : currentHref({ ...place, href: place.href }, targets)));
  const [href, setHref] = useState(current);
  const [text, setText] = useState("");
  /** Which result Enter picks. The best one is on top, so that is where it starts. */
  const [picked, setPicked] = useState(0);
  const query = href.trim();
  const searching = query !== "" && !looksLikeAddress(query);
  const matches = useMemo(() => (searching ? matchTargets(targets, query) : []), [searching, query, targets]);
  const index = Math.min(picked, matches.length - 1);
  const match = matches[index];
  const matchId = match && `${uid}-match-${index}`;
  useEffect(() => {
    if (matchId) document.getElementById(matchId)?.scrollIntoView({ block: "nearest" });
  }, [matchId]);

  const link = (to: PostLink, title: string) => {
    if (place.needsText) insertLink(editor, to, text.trim() || title);
    else setLink(editor, to);
    onClose();
  };
  const linkToTarget = ({ href: address, postId, label }: LinkTarget) => link({ href: address, postId }, label);
  const linkToTyped = (typed: string) => {
    const clean = normaliseHref(typed);
    if (!clean) return void toast.error("Use a full https:// link, an email address, a site link like /pricing, or #section.");
    link(linkToAddress(clean, targets), typed);
  };
  // Words that match a page link to it; anything else is taken as typed.
  const apply = () => {
    if (match) return linkToTarget(match);
    if (query && query !== current) return linkToTyped(query);
    if (!query && place.href !== null) removeLink(editor);
    onClose();
  };

  const onKeyDown = (event: React.KeyboardEvent) => {
    const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
    if (step === 0 || matches.length === 0 || event.nativeEvent.isComposing) return;
    event.preventDefault();
    setPicked((index + step + matches.length) % matches.length);
  };

  return (
    <ResponsiveDialog open onOpenChange={(open) => !open && onClose()}>
      <ResponsiveDialogContent
        className="sm:max-w-md"
        onCloseAutoFocus={(event) => {
          // Back to the text, also when this was opened from the bar under a link, which is gone by now.
          event.preventDefault();
          focusText(editor);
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
              aria-autocomplete="list"
              aria-expanded={matches.length > 0}
              aria-controls={match && `${uid}-matches`}
              aria-activedescendant={matchId}
              onKeyDown={onKeyDown}
              onChange={(event) => {
                setHref(event.target.value);
                setPicked(0);
              }}
            />
          </FormField>
          {/* The caret stays in the field, so the results are no Tab stops. */}
          {matches.length > 0 && (
            <div id={`${uid}-matches`} role="listbox" aria-label="Matching pages" className="-mx-1 space-y-0.5">
              {matches.map((target, position) => (
                <button
                  key={target.href}
                  id={`${uid}-match-${position}`}
                  type="button"
                  role="option"
                  tabIndex={-1}
                  aria-selected={position === index}
                  onClick={() => linkToTarget(target)}
                  className={cn(
                    "flex min-h-11 w-full items-center justify-between gap-3 rounded-md px-2 py-1.5 text-left text-sm hover:bg-muted md:min-h-8",
                    position === index && "bg-muted",
                  )}
                >
                  <span className="min-w-0 truncate">{target.label}</span>
                  <span className="shrink-0 text-xs text-muted-foreground">{target.hint}</span>
                </button>
              ))}
            </div>
          )}
          <p role="status" className="px-1 text-sm text-muted-foreground empty:absolute">
            {searching && matches.length === 0 && "Nothing matches. Paste a full link instead."}
          </p>
          {place.needsText && (
            <FormField label="Text to show" htmlFor={`${uid}-text`} hint="Leave it empty to use the page's title or the address.">
              <Input
                id={`${uid}-text`}
                value={text}
                autoComplete="off"
                placeholder={searching ? match?.label : query}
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
