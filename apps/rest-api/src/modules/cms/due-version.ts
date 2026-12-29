import { z } from "zod";
import type { EditorRow } from "@repo/cms/draft/draft-row";
import { getCmsContentForEditor } from "@repo/supabase/queries/cms/content";
import { getCmsRevision } from "@repo/supabase/queries/cms/revisions";
import type { DuePost } from "@/modules/cms/due-posts";

/**
 * What goes live for a due post, in the shape the publish checks read. For a
 * first publish that is the draft as it is saved now. For a planned update it
 * is the version stored in the history when it was planned.
 */

type Client = Parameters<typeof getCmsContentForEditor>[0];

const ids = z.array(z.string());

/** The lists cms_content_snapshot puts next to the columns. The columns themselves are those of the row. */
const versionSchema = z.looseObject({
  sections: z.array(z.object({ id: z.string(), title: z.string(), anchor: z.string(), body: z.json() })),
  author_ids: ids,
  category_ids: ids,
  tag_ids: ids,
  related_ids: ids,
});

/** A post as it was in a stored version: the version's text and settings, with the post's own id, status and dates. */
export function rowOfVersion(row: EditorRow, snapshot: unknown): EditorRow {
  const { sections, author_ids, category_ids, tag_ids, related_ids, ...columns } = versionSchema.parse(snapshot);
  return {
    ...row,
    ...columns,
    sections: sections.map((section, position) => ({ ...section, position })),
    credits: author_ids.map((author_id, position) => ({ author_id, position })),
    categories: category_ids.map((category_id) => ({ category_id })),
    tags: tag_ids.map((tag_id) => ({ tag_id })),
    related: related_ids.map((related_id, position) => ({ related_id, position })),
  };
}

/** Null when it isn't there to publish any more: the post is gone, or its update was cancelled or replaced. */
export async function loadDueVersion(client: Client, post: DuePost): Promise<EditorRow | null> {
  const { data: row, error } = await getCmsContentForEditor(client, post.content_id);
  if (error) throw error;
  if (!row || post.revision_id === null) return row;
  if (row.planned_revision_id !== post.revision_id) return null;
  const version = await getCmsRevision(client, post.content_id, post.revision_id);
  if (version.error) throw version.error;
  return version.data && rowOfVersion(row, version.data.snapshot);
}
