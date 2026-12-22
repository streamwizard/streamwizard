"use client";

import { useState } from "react";
import { CircleAlert } from "lucide-react";
import { Button } from "@repo/ui";
import type { ContentDraft, ContentType } from "@/lib/cms/draft";
import { clashSentences, conflictTitle, safetyText, sideLabels } from "@/lib/cms/editor/conflict-text";
import type { Conflict, Side } from "@/lib/cms/editor/post-saves";
import type { RevisionNames } from "@/lib/cms/revisions/names";
import { ConflictDialog } from "./dialogs/conflict-dialog";

interface ConflictBannerProps {
  type: ContentType;
  conflict: Conflict;
  /** The draft on screen: typing can go on while nobody chose. */
  draft: ContentDraft;
  /** What the authors, tags and the like of this page are called. */
  names: RevisionNames;
  /** Addresses by image id. */
  images: Record<string, { url: string }>;
  onChoose: (side: Side) => void;
  /** A choice is on its way. */
  busy: boolean;
}

/** Two people changed the same part of a post. Says what, and asks which one to go on with. */
export function ConflictBanner({ type, conflict, draft, names, images, onChoose, busy }: ConflictBannerProps) {
  const [comparing, setComparing] = useState(false);
  const { theirs, clashes, kept } = conflict;
  const labels = sideLabels(theirs);
  return (
    <div
      role="alert"
      className="flex flex-wrap items-center gap-3 rounded-lg border border-destructive/50 bg-destructive/5 p-3 text-sm"
    >
      <CircleAlert className="size-4 shrink-0 text-destructive" aria-hidden />
      <p className="min-w-60 flex-1 break-words">
        <strong className="font-medium">{conflictTitle(theirs)}</strong>{" "}
        {[...clashSentences(type, clashes, theirs), safetyText(kept)].join(" ")}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" className="h-11 md:h-8" onClick={() => setComparing(true)}>
          Compare
        </Button>
        {(["theirs", "mine"] as const).map((side) => (
          <Button key={side} size="sm" variant="outline" className="h-11 md:h-8" disabled={busy} onClick={() => onChoose(side)}>
            {labels[side]}
          </Button>
        ))}
      </div>
      {comparing && (
        <ConflictDialog
          type={type}
          conflict={conflict}
          draft={draft}
          names={names}
          images={images}
          busy={busy}
          onChoose={(side) => {
            setComparing(false);
            onChoose(side);
          }}
          onClose={() => setComparing(false)}
        />
      )}
    </div>
  );
}
