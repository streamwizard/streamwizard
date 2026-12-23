import type { ContentType } from "@repo/cms";
import type { CmsContentStatus } from "@repo/supabase/queries/cms/content";
import type { ContentDraft } from "@/lib/cms/draft";
import type { loadDraftImages } from "@/lib/cms/media/draft-images";
import type { RevisionNames } from "@/lib/cms/revisions/names";
import type { CommentQuote } from "@/schemas/cms-comments";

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
  /** The heading it is about, when it is about one. */
  anchor: string | null;
  /** The text it is about, as it was then. */
  quote: CommentQuote | null;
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

/** A change an admin's AI agent proposes to a post, while nobody has decided on it. */
export interface CmsProposal {
  id: string;
  agent: string;
  /** Whose agent it is. Null when that account is gone. */
  owner: CmsPerson | null;
  /** Why, in the agent's words. */
  note: string | null;
  createdAt: string;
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

/** A key with which an admin's AI agent prepares drafts. Never the key itself. */
export interface AgentKeyRow {
  id: string;
  name: string;
  /** How the key begins, to recognise it by. */
  start: string;
  /** Whose agent it is. */
  owner: string | null;
  /** "no admin": the owner isn't an admin anymore. */
  state: "works" | "ended" | "off" | "no admin";
  createdAt: string;
  expiresAt: string;
  lastUsedAt: string | null;
}

/** The post as someone else saved it, while this editor had unsaved changes. */
export interface TheirVersion {
  draft: ContentDraft;
  /** The images in it, by id. */
  images: Awaited<ReturnType<typeof loadDraftImages>>["images"];
  /** What its authors, categories, tags and related posts are called. */
  names: RevisionNames;
  lockVersion: number;
  contentVersion: number;
  savedAt: string | null;
  /** Who saved it. Null when nobody can say. */
  by: string | null;
  /** The same admin saved it, from another tab or device. */
  own: boolean;
}
