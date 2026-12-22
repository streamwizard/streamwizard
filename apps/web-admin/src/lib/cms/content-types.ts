import type { ContentType } from "@repo/cms";
import type { CmsContentStatus } from "@repo/supabase/queries/cms/content";

// How each kind of post is named in the admin.

export interface ContentTypeLabels {
  /** "Blog post": in sentences and the editor's header. */
  name: string;
  /** "Blog": the list's type badge. */
  badge: string;
  /** "Blog posts": the type filter. */
  plural: string;
  /** "New blog post": the create button and the template picker. */
  create: string;
  untitled: string;
}

export const CONTENT_TYPE_LABELS: Record<ContentType, ContentTypeLabels> = {
  blog: { name: "Blog post", badge: "Blog", plural: "Blog posts", create: "New blog post", untitled: "Untitled post" },
  guide: { name: "Guide", badge: "Guide", plural: "Guides", create: "New guide", untitled: "Untitled guide" },
  challenge: {
    name: "Challenge",
    badge: "Challenge",
    plural: "Challenges",
    create: "New challenge",
    untitled: "Untitled challenge",
  },
};

export const CONTENT_STATUS_LABELS: Record<CmsContentStatus, string> = {
  draft: "Draft",
  scheduled: "Scheduled",
  published: "Published",
  archived: "Archived",
};
