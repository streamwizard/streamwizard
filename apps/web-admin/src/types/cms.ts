import type { ContentType } from "@repo/cms";
import type { CmsContentStatus } from "@repo/supabase/queries/cms/content";

// Shapes the Content section's server actions hand to its components.

/** An account an author can be linked to, from the author editor's search. */
export interface CmsAccountOption {
  id: string;
  name: string;
  email: string | null;
  avatarUrl: string | null;
}

/** An admin who can be mentioned in a comment. */
export interface CmsMentionOption extends CmsPerson {
  id: string;
  /** Why mentioning them notifies nobody. Null when it reaches them in Discord. */
  problem: "no-discord" | "shared-name" | null;
}

/** An admin's note on a draft, as the comments sheet shows it. */
export interface CmsCommentView {
  id: string;
  body: string;
  anchor: string | null;
  sectionId: string | null;
  parentId: string | null;
  authorId: string | null;
  createdAt: string;
  resolvedAt: string | null;
  /** Deleted while it had replies: the text is gone, the thread isn't. */
  deleted: boolean;
  /** Whether the admin who asked may delete it. */
  canDelete: boolean;
}

/** A shared preview link that still works. */
export interface CmsPreviewLink {
  id: string;
  /** What it's for, when the admin who made it said so. */
  label: string | null;
  /** Who made it. Null when that account is gone. */
  madeBy: string | null;
  expiresAt: string;
  /** Null until someone opens it. */
  lastOpenedAt: string | null;
}

/** Who wrote a version or a comment. */
export interface CmsPerson {
  name: string;
  avatarUrl: string | null;
}

/** One post in the command palette: a search hit, or one opened lately. */
export interface PalettePost {
  id: string;
  type: ContentType;
  status: CmsContentStatus;
  title: string;
  /** Where the search found it. */
  match: { section: string | null; snippet: string | null } | null;
}
