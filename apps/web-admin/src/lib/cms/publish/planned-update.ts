/** An update to a live post that waits for its time. */
export interface PlannedUpdate {
  /** The version that goes live, in the post's history. */
  revisionId: string;
  publishAt: string;
  /** When the version was stored. Later changes to the draft aren't in it. */
  plannedAt: string;
}

interface PlannablePost {
  planned_revision_id: string | null;
  publish_at: string | null;
  planned: { created_at: string } | null;
}

export function plannedUpdate({ planned_revision_id, publish_at, planned }: PlannablePost): PlannedUpdate | null {
  if (!planned_revision_id || !publish_at || !planned) return null;
  return { revisionId: planned_revision_id, publishAt: publish_at, plannedAt: planned.created_at };
}
