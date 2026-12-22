import { Card, CardContent } from "@repo/ui/components/ui/card";
import type { ContentDiff, FieldChange, ItemChange, NameKind, SectionChange } from "@/lib/cms/revisions/compare-content";
import type { RevisionImages, RevisionNames } from "@/lib/cms/revisions/names";
import { BlockList } from "./block-list";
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

function ChangeCard({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <Card className="gap-0 overflow-hidden py-0">
      <h2 className="border-b px-4 py-3 text-sm font-semibold break-words">{title}</h2>
      <CardContent className="px-0 text-sm leading-6">{children}</CardContent>
    </Card>
  );
}

function Rows({ rows }: { rows: { label: string; value: React.ReactNode }[] }) {
  return (
    <dl className="divide-y">
      {rows.map(({ label, value }) => (
        <div key={label} className="grid gap-x-4 px-4 py-2 sm:grid-cols-[12rem_minmax(0,1fr)]">
          <dt className="text-muted-foreground">{label}</dt>
          <dd className="min-w-0">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function ContentChanges({
  diff,
  guide,
  names,
  images,
}: {
  diff: ContentDiff;
  guide: boolean;
  names: RevisionNames;
  images: RevisionImages;
}) {
  const rows = [
    ...diff.fields.map((field) => ({ label: field.label, value: <Field field={field} names={names} images={images} /> })),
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
        <ChangeCard title={guide ? "Intro" : "Body"}>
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
        return (
          <ChangeCard key={section.id} title={sectionSummary(section)}>
            {details.length > 0 && <Rows rows={details} />}
            {section.body.changed && <BlockList diff={section.body} images={images} />}
          </ChangeCard>
        );
      })}
    </>
  );
}
