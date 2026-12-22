import { contentIndexPath } from "@repo/cms";
import { Input } from "@repo/ui";
import type { ContentType } from "@/lib/cms/draft";
import { slugInUse, slugProblem, type SlugUse } from "@/lib/cms/publish/slug-use";
import { FormField, fieldState } from "../form-field";

/** The slug, with what is wrong with it underneath. A bad one still saves; it only holds up publishing. */
export function SlugField({
  id,
  type,
  value,
  publishedSlug,
  use,
  onChange,
}: {
  id: string;
  type: ContentType;
  value: string;
  publishedSlug: string | null;
  use: SlugUse | null;
  onChange: (slug: string) => void;
}) {
  const error = slugProblem(value) ?? (use?.blocks ? slugInUse(use.title) : null);
  return (
    <FormField
      label="Slug"
      htmlFor={id}
      error={error}
      hint={
        <>
          {`streamwizard.org${contentIndexPath(type)}/${value || "…"}`}
          {!error && publishedSlug && publishedSlug !== value && ". The old URL will redirect."}
          {!error && use && (
            <span className="mt-1 block text-amber-600 dark:text-amber-400">
              {`Another post, "${use.title.trim() || "Untitled"}", has this slug too. Only one of the two can go live with it.`}
            </span>
          )}
        </>
      }
    >
      <Input id={id} value={value} {...fieldState(id, !!error)} onChange={(event) => onChange(event.target.value)} />
    </FormField>
  );
}
