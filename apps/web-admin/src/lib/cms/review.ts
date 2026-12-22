// Where a draft stands with the other admins. Advisory: it never blocks
// publishing, it just says out loud whether anyone has looked at this yet.
// Every admin can set any of these; there is no author/editor split.

export const REVIEW_STATES = ["none", "requested", "changes", "approved"] as const;
export type ReviewState = (typeof REVIEW_STATES)[number];

export const REVIEW_LABELS: Record<ReviewState, string> = {
  none: "Not in review",
  requested: "Waiting for a read",
  changes: "Changes asked for",
  approved: "Looks good",
};

/** What the badge should look like, in the variants @repo/ui's Badge takes. */
export const REVIEW_BADGE: Record<ReviewState, "outline" | "secondary" | "default" | "destructive"> = {
  none: "outline",
  requested: "secondary",
  changes: "destructive",
  approved: "default",
};

/** Worth filtering the content list by; "none" is every post nobody has asked about. */
export const REVIEW_FILTER_STATES = REVIEW_STATES.filter((state) => state !== "none") as Exclude<
  ReviewState,
  "none"
>[];

export function asReviewState(value: string | null | undefined): ReviewState {
  return REVIEW_STATES.includes(value as ReviewState) ? (value as ReviewState) : "none";
}

/** Where a draft stands, and whether it was edited after someone said it looks good. */
export interface Review {
  state: ReviewState;
  /** When someone read it. Null for "none", "requested", and reviews from before this was stored. */
  reviewedAt: string | null;
  outdated: boolean;
}

/** The parts of a cms_content row a review is made of. */
interface ReviewRow {
  review_state: string;
  reviewed_at: string | null;
  updated_at: string;
  /** When the content itself last changed, where the row has it. Null when nothing was saved yet. */
  draft_saved_at?: string | null;
}

export function reviewOf(row: ReviewRow): Review {
  const state = asReviewState(row.review_state);
  // updated_at also moves when a post is scheduled, so it is only the second choice.
  const editedAt = row.draft_saved_at === undefined ? row.updated_at : row.draft_saved_at;
  return {
    state,
    reviewedAt: row.reviewed_at,
    outdated: state === "approved" && !!row.reviewed_at && !!editedAt && editedAt > row.reviewed_at,
  };
}

type ReviewStanding = Pick<Review, "state" | "outdated">;

export function reviewLabel({ state, outdated }: ReviewStanding): string {
  return outdated ? `${REVIEW_LABELS[state]}, before the last edits` : REVIEW_LABELS[state];
}

export function reviewBadge({ state, outdated }: ReviewStanding) {
  return outdated ? "secondary" : REVIEW_BADGE[state];
}

/**
 * The states worth offering next, so the menu isn't a list with the current
 * one in it. An outdated one can be given again, for the text as it is now.
 */
export function nextReviewStates({ state: current, outdated }: ReviewStanding): ReviewState[] {
  return REVIEW_STATES.filter((state) => state !== current || outdated);
}

export interface CommentCounts {
  /** Open threads, replies not counted: that is what a badge should say. */
  open: number;
  resolved: number;
}

export function countComments(
  comments: readonly { parentId: string | null; resolvedAt: string | null }[],
): CommentCounts {
  let open = 0;
  let resolved = 0;
  for (const comment of comments) {
    if (comment.parentId) continue;
    if (comment.resolvedAt) resolved++;
    else open++;
  }
  return { open, resolved };
}
