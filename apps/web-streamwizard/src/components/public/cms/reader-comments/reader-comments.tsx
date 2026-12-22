import { CONTENT_TYPES, contentPath, type ContentType } from "@repo/cms";
import { publicComments } from "@/server/reader-comments/public-comments";
import { CommentsSection } from "./comments-section";

/**
 * The comments under a post, or nothing when no admin opened them. The page
 * itself only gets an empty frame: the comments load when someone scrolls near
 * them, so they never slow down or break the article, and search engines don't
 * take other people's words for ours.
 */
export async function ReaderComments({ contentId, type, slug }: { contentId: string; type: ContentType; slug: string }) {
  if (!CONTENT_TYPES[type].hasReaderComments || !(await publicComments.isOpen(contentId))) return null;
  return <CommentsSection contentId={contentId} path={contentPath(type, slug)} />;
}
