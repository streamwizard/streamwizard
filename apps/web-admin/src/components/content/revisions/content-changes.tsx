import { Card, CardContent } from "@repo/ui/components/ui/card";
import type { ContentDiff, FieldChange, ItemChange, NameKind, SectionChange } from "@/lib/cms/revisions/compare-content";
import type { RevisionImages, RevisionNames } from "@/lib/cms/revisions/names";
import { BlockList } from "./block-list";
import { fieldPart, sectionPart, type FieldKey, type Part } from "@/lib/cms/editor/bring-back";
import type { ContentDraft } from "@/lib/cms/draft";
import type { DraftImages } from "@/lib/cms/media/draft-images";
import { BringBackButton } from "./bring-back-button";
import { Added, DiffText, FromTo, Removed } from "./diff-text";
import { ImagePair } from "./image-pair";

// Every difference between a version and the draft: the fields and settings
// first, then the text itself.

const DELETED: Record<NameKind, string> = {
  author: "A deleted author",
  category: "A deleted category",
  tag: "A deleted tag",
  post: "A deleted post",
};

function Items({ of, items, names }: { of: NameKind | null; items: ItemChange[]; names: RevisionNames }) {
  return (
    <ul className="flex flex-wrap gap-x-3 gap-y-1">
      {items.map(({ item, kind }, index) => {
        const name = of ? (names[of]?.[item] ?? DELETED[of]) : item;
        return (
          <li key={index}>
            {kind === "removed" ? <Removed>{name}</Removed> : kind === "added" ? <Added>{name}</Added> : `${name} (other place)`}
          </li>
        );
      })}
    </ul>
  );
}

function Field({ field, names, images }: { field: FieldChange; names: RevisionNames; images: RevisionImages }) {
  switch (field.kind) {
    case "text":
      return (
        <p className="break-words whitespace-pre-wrap">
          <DiffText parts={field.parts} />
        </p>
      );
    case "value":
      return <FromTo from={field.from} to={field.to} />;
    case "image":
      return <ImagePair from={field.from} to={field.to} images={images} />;
    case "items":
      return <Items of={field.of} items={field.items} names={names} />;
  }
}

function sectionSummary({ kind, moved, title }: SectionChange): string {
  const name = title.trim() || "Untitled section";
  if (kind === "added") return `New section: ${name}`;
  if (kind === "removed") return `Removed section: ${name}`;
  const places = Math.abs(moved);
  return `Section: ${name}${moved ? ` · Moved ${moved > 0 ? "down" : "up"} ${places} ${places === 1 ? "place" : "places"}` : ""}`;
}

function ChangeCard({ title, action, children }: { title: string; action?: React.ReactNode; children: React.ReactNode }) {
  return (
    <Card className="gap-0 overflow-hidden py-0">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3">
        <h2 className="min-w-0 text-sm font-semibold break-words">{title}</h2>
        {action}
      </div>
      <CardContent className="px-0 text-sm leading-6">{children}</CardContent>
    </Card>
  );
}

function Rows({ rows }: { rows: { label: string; value: React.ReactNode; action?: React.ReactNode }[] }) {
  return (
    <dl className="divide-y">
      {rows.map(({ label, value, action }) => (
        <div key={label} className="grid gap-x-4 px-4 py-2 sm:grid-cols-[12rem_minmax(0,1fr)]">
          <dt className="text-muted-foreground">{label}</dt>
          <dd className="flex min-w-0 flex-wrap items-start justify-between gap-2">
            <div className="min-w-0 flex-1 basis-60">{value}</div>
            {action}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** The version the parts come from. */
export interface VersionParts {
  contentId: string;
  /** Its text, with the images as they are now. */
  draft: ContentDraft;
  images: DraftImages;
  /** When it was made. Null for the one on the site. */
  versionOf: string | null;
}

export function ContentChanges({
  version,
  diff,
  guide,
  names,
  images,
}: {
  /** Offers to bring each part of it back. Left out: the changes only. */
  version?: VersionParts;
  diff: ContentDiff;
  guide: boolean;
  names: RevisionNames;
  images: RevisionImages;
}) {
  const back = (label: string, part: Part | null, shown: DraftImages = {}) =>
    version &&
    part && (
      <BringBackButton contentId={version.contentId} label={label} part={part} versionOf={version.versionOf} images={shown} />
    );
  const fieldBack = (field: FieldChange) => {
    if (!version) return null;
    const part = fieldPart(version.draft, field.key as FieldKey);
    if (field.kind !== "image" || !field.from) return back(field.label, part);
    // A picture that was deleted can't come back.
    const image = version.images[field.from];
    return image && back(field.label, part, { [field.from]: image });
  };
  const body = guide ? "Intro" : "Body";
  const rows = [
    ...diff.fields.map((field) => ({
      label: field.label,
      value: <Field field={field} names={names} images={images} />,
      action: fieldBack(field),
    })),
    ...(diff.other.length > 0 ? [{ label: "Something else", value: `Something else changed here (${diff.other.join(", ")}).` }] : []),
  ];
  return (
    <>
      {rows.length > 0 && (
        <ChangeCard title="Details and settings">
          <Rows rows={rows} />
        </ChangeCard>
      )}
      {diff.body && (
        <ChangeCard title={body} action={version && back(body, fieldPart(version.draft, "body"))}>
          <BlockList diff={diff.body} images={images} />
        </ChangeCard>
      )}
      {diff.sections.map((section) => {
        const details = [
          ...(section.titleParts.some((part) => part.kind !== "same")
            ? [{ label: "Section title", value: <DiffText parts={section.titleParts} /> }]
            : []),
          ...(section.anchor ? [{ label: "Link to this section", value: <FromTo {...section.anchor} /> }] : []),
        ];
        const old = !version || section.kind === "added" ? null : sectionPart(version.draft, section.id, section.moved !== 0);
        const name = old?.kind === "section" && old.section.title.trim();
        return (
          <ChangeCard
            key={section.id}
            title={sectionSummary(section)}
            action={back(name ? `Section "${name}"` : "Section", old)}
          >
            {details.length > 0 && <Rows rows={details} />}
            {section.body.changed && <BlockList diff={section.body} images={images} />}
          </ChangeCard>
        );
      })}
    </>
  );
}
