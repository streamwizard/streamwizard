"use client";

import { useId, useState } from "react";
import { parseChallengeReadme, type ChallengeReadme } from "@repo/cms";
import { Button, Label, Textarea } from "@repo/ui";
import {
  ResponsiveDialog,
  ResponsiveDialogContent,
  ResponsiveDialogDescription,
  ResponsiveDialogFooter,
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
} from "@/components/shared/responsive-dialog";
import { referenceSummary, type ReferenceKind } from "@/lib/cms/challenge";

// A README pasted by hand, for one that isn't on main yet. Only the block's
// own list (commands or settings) comes across.

export function PasteReadmeDialog({
  kind,
  missing,
  onRead,
  onClose,
}: {
  kind: ReferenceKind;
  /** What to say when the README has none of that list. */
  missing: string;
  onRead: (readme: ChallengeReadme) => void;
  onClose: () => void;
}) {
  const uid = useId();
  const [markdown, setMarkdown] = useState("");
  const [error, setError] = useState<string | null>(null);

  const read = () => {
    const readme = parseChallengeReadme(markdown);
    if (!referenceSummary(kind, readme)) return setError(`${missing} Paste the whole README, tables included.`);
    onRead(readme);
  };

  return (
    <ResponsiveDialog open onOpenChange={(open) => !open && onClose()}>
      <ResponsiveDialogContent className="sm:max-w-2xl">
        <ResponsiveDialogHeader>
          <ResponsiveDialogTitle>Paste a README</ResponsiveDialogTitle>
          <ResponsiveDialogDescription>
            For a README that isn&apos;t on main yet. Only the {kind} come across; the rest is ignored.
          </ResponsiveDialogDescription>
        </ResponsiveDialogHeader>
        <Label htmlFor={`${uid}-readme`} className="sr-only">
          README Markdown
        </Label>
        <Textarea
          id={`${uid}-readme`}
          value={markdown}
          rows={14}
          className="max-h-[50vh] font-mono text-xs"
          placeholder="# Minecraft, but…"
          aria-invalid={!!error}
          aria-describedby={error ? `${uid}-error` : undefined}
          onChange={(event) => {
            setMarkdown(event.target.value);
            setError(null);
          }}
        />
        {error && (
          <p id={`${uid}-error`} className="text-xs text-destructive">
            {error}
          </p>
        )}
        <ResponsiveDialogFooter>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={read} disabled={!markdown.trim()}>
            Read it
          </Button>
        </ResponsiveDialogFooter>
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  );
}
