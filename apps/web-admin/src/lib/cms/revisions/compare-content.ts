import type { Doc } from "@repo/cms";
import { diffDocs, type DocDiff } from "@repo/cms/diff/diff-docs";
import { diffIds } from "@repo/cms/diff/sequence";
import { diffPlainText, type TextPart } from "@repo/cms/diff/text";
import { DIFFICULTIES, emptyDoc, type ContentDraft, type DraftSection } from "@/lib/cms/draft";
import { withoutFiles } from "@/lib/cms/media/doc-images";

// Everything that differs between two states of a post: its text, its
// settings and what it is filed under. Pure.

export type NameKind = "author" | "category" | "tag" | "post";

/** Items that came, went or changed places. */
export interface ItemChange {
  /** An id to look up by the change's `of`, or the text itself when that is null. */
  item: string;
  kind: "added" | "removed" | "moved";
}

export type FieldChange = { key: keyof ContentDraft; label: string } & (
  | { kind: "text"; parts: TextPart[] }
  /** "" when it was or is empty. */
  | { kind: "value"; from: string; to: string }
  | { kind: "image"; from: string | null; to: string | null }
  | { kind: "items"; of: NameKind | null; items: ItemChange[] }
);

export interface SectionChange {
  id: string;
  kind: "added" | "removed" | "changed";
  title: string;
  titleParts: TextPart[];
  /** Places it moved down, or up when negative. */
  moved: number;
  /** The section's link on the page, when that differs. */
  anchor: { from: string; to: string } | null;
  body: DocDiff;
}

export interface ContentDiff {
  fields: FieldChange[];
  /** Null when the body is the same. */
  body: DocDiff | null;
  sections: SectionChange[];
  /** Stored fields this comparison has no name for. */
  other: string[];
  /** False only when nothing differs, settings included. */
  changed: boolean;
}

type FieldSpec =
  | { label: string; kind: "text" }
  | { label: string; kind: "value"; show?: (value: never) => string }
  | { label: string; kind: "image" }
  | { label: string; kind: "items"; of: NameKind | null; ordered: boolean }
  /** A stored field that does nothing: whether readers can comment isn't part of the draft. */
  | { kind: "unused" }
  /** Compared on its own below. */
  | { kind: "body" | "sections" };

const onOff = (value: boolean) => (value ? "On" : "Off");

/** Every field of a draft, in the order the page lists them. A new one doesn't compile until it's here. */
const FIELDS: Record<keyof ContentDraft, FieldSpec> = {
  title: { label: "Title", kind: "text" },
  slug: { label: "Address", kind: "value" },
  summary: { label: "Summary", kind: "text" },
  excerpt: { label: "Excerpt", kind: "text" },
  body: { kind: "body" },
  sections: { kind: "sections" },
  coverAssetId: { label: "Cover image", kind: "image" },
  authorIds: { label: "Authors", kind: "items", of: "author", ordered: true },
  categoryIds: { label: "Categories", kind: "items", of: "category", ordered: false },
  primaryCategoryId: { label: "Primary category", kind: "items", of: "category", ordered: false },
  tagIds: { label: "Tags", kind: "items", of: "tag", ordered: false },
  relatedIds: { label: "Related", kind: "items", of: "post", ordered: true },
  isFeatured: { label: "Featured", kind: "value", show: onOff },
  pinnedRank: { label: "Pin position", kind: "value" },
  commentsEnabled: { kind: "unused" },
  seoTitle: { label: "SEO title", kind: "text" },
  seoDescription: { label: "Meta description", kind: "text" },
  ogAssetId: { label: "Social image", kind: "image" },
  canonicalUrl: { label: "Canonical URL", kind: "value" },
  noindex: { label: "Hide from search engines", kind: "value", show: onOff },
  difficulty: { label: "Difficulty", kind: "value", show: (value: keyof typeof DIFFICULTIES) => DIFFICULTIES[value] },
  estimatedMinutes: { label: "Time to complete (minutes)", kind: "value" },
  prerequisites: { label: "Prerequisites", kind: "items", of: null, ordered: true },
};

export function fieldLabel(key: keyof ContentDraft, guide: boolean): string {
  const spec = FIELDS[key];
  if ("label" in spec) return spec.label;
  return key === "sections" ? "Sections" : guide ? "Intro" : "Body";
}

const asList = (value: unknown): string[] => (Array.isArray(value) ? value : value ? [value] : []) as string[];

function itemChanges(before: unknown, after: unknown, ordered: boolean): ItemChange[] {
  // Categories and tags have no order: the database and the editor each use their own.
  const [old, now] = [asList(before), asList(after)].map((list) => (ordered ? list : [...list].sort())) as [string[], string[]];
  return diffIds(old, now).flatMap((step): ItemChange[] => {
    if (step.kind === "removed") return [{ item: old[step.a]!, kind: "removed" }];
    if (step.kind === "added") return [{ item: now[step.b]!, kind: "added" }];
    return ordered && step.moved !== 0 ? [{ item: now[step.b]!, kind: "moved" }] : [];
  });
}

function fieldChange(key: keyof ContentDraft, before: ContentDraft, after: ContentDraft): FieldChange[] {
  const spec = FIELDS[key];
  const from = before[key];
  const to = after[key];
  switch (spec.kind) {
    case "text":
      return from === to ? [] : [{ key, label: spec.label, kind: "text", parts: diffPlainText(from as string, to as string) }];
    case "value": {
      const show = (value: unknown) =>
        value === null || value === "" ? "" : ((spec.show as ((value: unknown) => string) | undefined)?.(value) ?? String(value));
      return from === to ? [] : [{ key, label: spec.label, kind: "value", from: show(from), to: show(to) }];
    }
    case "image":
      return from === to ? [] : [{ key, label: spec.label, kind: "image", from: from as string | null, to: to as string | null }];
    case "items": {
      const items = itemChanges(from, to, spec.ordered);
      return items.length > 0 ? [{ key, label: spec.label, kind: "items", of: spec.of, items }] : [];
    }
    default:
      return [];
  }
}

function sectionChanges(before: DraftSection[], after: DraftSection[]): SectionChange[] {
  const whole = (kind: "added" | "removed", section: DraftSection): SectionChange => {
    const [from, to]: [Doc, Doc] = kind === "added" ? [emptyDoc(), section.body] : [section.body, emptyDoc()];
    const { id, title } = section;
    return { id, kind, title, titleParts: [], moved: 0, anchor: null, body: diffDocs(from, to) };
  };
  return diffIds(
    before.map((section) => section.id),
    after.map((section) => section.id),
  ).flatMap((step): SectionChange[] => {
    if (step.kind === "removed") return [whole("removed", before[step.a]!)];
    if (step.kind === "added") return [whole("added", after[step.b]!)];
    const was = before[step.a]!;
    const now = after[step.b]!;
    const body = diffDocs(was.body, now.body);
    const anchor = was.anchor === now.anchor ? null : { from: was.anchor ?? "", to: now.anchor ?? "" };
    if (step.moved === 0 && was.title === now.title && !anchor && !body.changed) return [];
    const { id, title } = now;
    return [{ id, kind: "changed", title, titleParts: diffPlainText(was.title, title), moved: step.moved, anchor, body }];
  });
}

export function compareContent(from: ContentDraft, to: ContentDraft, other: string[] = []): ContentDiff {
  const before = withoutFiles(from);
  const after = withoutFiles(to);
  const fields = (Object.keys(FIELDS) as (keyof ContentDraft)[]).flatMap((key) => fieldChange(key, before, after));
  const body = diffDocs(before.body, after.body);
  const sections = sectionChanges(before.sections, after.sections);
  return {
    fields,
    body: body.changed ? body : null,
    sections,
    other,
    changed: fields.length > 0 || body.changed || sections.length > 0 || other.length > 0,
  };
}
