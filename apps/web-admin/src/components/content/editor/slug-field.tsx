import { contentIndexPath, slugify } from "@repo/cms";
import type { ContentType } from "@/lib/cms/draft";
import { slugInUse, slugNote, slugProblem, type SlugUse } from "@repo/cms/publish/slug-use";
import { FormField, fieldState } from "../form-field";
import { EditButton, Input } from "./lockable";

/** The slug, with what is wrong with it underneath. A bad one still saves; it only holds up publishing. */
export function SlugField({
  id,
  type,
  value,
  title,
  publishedSlug,
  use,
  onChange,
}: {
  id: string;
  type: ContentType;
  value: string;
  title: string;
  publishedSlug: string | null;
  use: SlugUse | null;
  onChange: (slug: string) => void;
}) {
  const error = slugProblem(value) ?? (use?.kind === "taken" ? slugInUse(use.title) : null);
  const note = error ? null : slugNote(use);
  const fromTitle = slugify(title);
  return (
    <FormField
      label="Slug"
      htmlFor={id}
      error={error}
      hint={
        <>
          {`streamwizard.org${contentIndexPath(type)}/${value || "…"}`}
          {!error && publishedSlug && publishedSlug !== value && ". The old URL will redirect."}
          {note && <span className="mt-1 block text-amber-600 dark:text-amber-400">{note}</span>}
        </>
      }
    >
      <div className="flex gap-2">
        <Input id={id} value={value} {...fieldState(id, !!error)} onChange={(event) => onChange(event.target.value)} />
        {fromTitle && fromTitle !== value && (
          <EditButton type="button" variant="outline" className="h-11 md:h-9" onClick={() => onChange(fromTitle)}>
            Use title
          </EditButton>
        )}
      </div>
    </FormField>
  );
}
