"use client";

import { useMemo } from "react";
import { CONTENT_TYPES } from "@repo/cms";
import { Button } from "@repo/ui";
import { ContentChanges } from "@/components/content/revisions/content-changes";
import { Added, Removed } from "@/components/content/revisions/diff-text";
import {
  ResponsiveDialog,
  ResponsiveDialogContent,
  ResponsiveDialogDescription,
  ResponsiveDialogFooter,
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
} from "@/components/shared/responsive-dialog";
import type { ContentDraft, ContentType } from "@/lib/cms/draft";
import { sideLabels } from "@/lib/cms/editor/conflict-text";
import type { Conflict, Side } from "@/lib/cms/editor/post-saves";
import { compareContent } from "@/lib/cms/revisions/compare-content";
import type { RevisionNames } from "@/lib/cms/revisions/names";

interface ConflictDialogProps {
  type: ContentType;
  conflict: Conflict;
  draft: ContentDraft;
  names: RevisionNames;
  images: Record<string, { url: string }>;
  busy: boolean;
  onChoose: (side: Side) => void;
  onClose: () => void;
}

const KINDS = ["author", "category", "tag", "post"] as const;

/** The two ways out of a conflict next to each other. What didn't clash is in both, so it isn't shown. */
export function ConflictDialog({ type, conflict, draft, names, images, busy, onChoose, onClose }: ConflictDialogProps) {
  const { theirs } = conflict;
  const labels = sideLabels(theirs);
  const diff = useMemo(() => {
    const sides = conflict.sides(draft);
    return compareContent(sides.theirs, sides.mine);
  }, [conflict, draft]);
  const allNames = Object.fromEntries(KINDS.map((kind) => [kind, { ...names[kind], ...theirs.names[kind] }]));
  const urls = Object.fromEntries(Object.entries({ ...theirs.images, ...images }).map(([id, image]) => [id, image.url]));
  const whose = theirs.own ? "the other tab" : (theirs.by ?? "the other person");
  return (
    <ResponsiveDialog open onOpenChange={(open) => !open && onClose()}>
      <ResponsiveDialogContent className="sm:max-w-3xl">
        <ResponsiveDialogHeader>
          <ResponsiveDialogTitle>Compare the two versions</ResponsiveDialogTitle>
          <ResponsiveDialogDescription>
            <Removed>Struck through</Removed> is only in the version from {whose}, <Added>underlined</Added> is only in{" "}
            {theirs.own ? "this tab" : "yours"}. Changes to other parts are both in, whichever you pick. The one you
            don&apos;t pick stays under Revisions.
          </ResponsiveDialogDescription>
        </ResponsiveDialogHeader>
        <div className="max-h-[60dvh] space-y-4 overflow-y-auto">
          {diff.changed ? (
            <ContentChanges diff={diff} guide={CONTENT_TYPES[type].hasSections} names={allNames} images={urls} />
          ) : (
            <p className="text-sm">The two versions say the same now.</p>
          )}
        </div>
        <ResponsiveDialogFooter>
          <Button variant="outline" disabled={busy} onClick={() => onChoose("theirs")}>
            {labels.theirs}
          </Button>
          <Button variant="outline" disabled={busy} onClick={() => onChoose("mine")}>
            {labels.mine}
          </Button>
        </ResponsiveDialogFooter>
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  );
}
