"use client";

import { useMemo, useState } from "react";
import { toast } from "sonner";
import {
  Badge,
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@repo/ui";
import { setContentReviewStateAction } from "@/actions/cms/comments";
import type { ContentDraft } from "@/lib/cms/draft";
import {
  REVIEW_LABELS,
  nextReviewStates,
  reviewBadge,
  reviewLabel,
  type Review,
  type ReviewState,
} from "@/lib/cms/review";

interface ReviewMenuProps {
  contentId: string;
  /** Where the draft stood when the server rendered the page. */
  review: Review;
  /** What's on screen, to notice edits made after a review. */
  draft: ContentDraft;
  /** Saves pending edits first, so a review covers what's on screen. Null when that failed. */
  flushThen: <R>(job: () => Promise<R>) => Promise<R | null>;
  /** The editor's transition. */
  start: (job: () => Promise<void>) => void;
  disabled: boolean;
}

/** Where this draft stands with the other admins, and the menu to change it. */
export function ReviewMenu({ contentId, review, draft, flushThen, start, disabled }: ReviewMenuProps) {
  const [server, setServer] = useState(review);
  const [standing, setStanding] = useState<Pick<Review, "state" | "outdated">>(review);
  // The draft `standing` was about.
  const [readDraft, setReadDraft] = useState(draft);

  // The page was rendered again, after publishing for one: the server knows best.
  if (server !== review) {
    setServer(review);
    setStanding(review);
    setReadDraft(draft);
  }

  // Only an approval goes out of date, so only then is every key press compared.
  const approved = standing.state === "approved";
  const edited = useMemo(
    () => approved && draft !== readDraft && JSON.stringify(draft) !== JSON.stringify(readDraft),
    [approved, draft, readDraft],
  );
  const shown = { ...standing, outdated: standing.outdated || edited };

  const choose = (state: ReviewState) =>
    start(async () => {
      // A save that lands after the review would make it look outdated. One that
      // fails, for a conflict say, means the server has other text than this screen.
      const result = await flushThen(() => setContentReviewStateAction(contentId, state));
      if (!result) return void toast.error("Couldn't save your last changes, so the review didn't change.");
      if (result.error) return void toast.error(result.error);
      setStanding({ state, outdated: false });
      setReadDraft(draft);
    });

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" className="h-11 md:h-9" disabled={disabled}>
          <Badge variant={reviewBadge(shown)}>{reviewLabel(shown)}</Badge>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {nextReviewStates(shown).map((state) => (
          <DropdownMenuItem key={state} onSelect={() => choose(state)}>
            {REVIEW_LABELS[state]}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
