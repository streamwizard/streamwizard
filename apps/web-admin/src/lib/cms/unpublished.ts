/**
 * Whether the working copy was edited after the live copy was made.
 *
 * `draftSavedAt` is cms_content.draft_saved_at: it only moves when the content
 * changes, settings included. updated_at also moves for a review or a
 * schedule. `publishedAt` is the live copy's snapshot_at, null when the post
 * isn't on the site.
 *
 * Both come from the database in one format, so they compare as text. A Date
 * would drop the microseconds.
 */
export function hasUnpublishedChanges(draftSavedAt: string | null, publishedAt: string | null): boolean {
  return draftSavedAt !== null && publishedAt !== null && draftSavedAt > publishedAt;
}
