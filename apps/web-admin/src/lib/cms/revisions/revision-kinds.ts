// Revision kinds as the admin names them. Plain data, so server pages and
// client components can both import it.

export type RevisionKind = "autosave" | "manual" | "publish" | "restore";

export const REVISION_KIND_LABELS: Record<RevisionKind, string> = {
  autosave: "Autosave",
  manual: "Saved version",
  publish: "Published",
  restore: "Before a restore",
};

/** What the person stored with a revision did. For a saved version or a publish that isn't always who wrote the text. */
export const REVISION_PERSON_LABELS: Record<RevisionKind, string> = {
  autosave: "last edited by",
  manual: "saved by",
  publish: "published by",
  restore: "by",
};
