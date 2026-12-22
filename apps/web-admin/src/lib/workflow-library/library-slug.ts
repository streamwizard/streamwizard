import { slugify } from "@repo/cms";

/** A workflow's address in the library: its name, and a piece of its id so two of the same name both fit. */
export function librarySlug(name: string, id: string): string {
  return `${slugify(name, 60) || "workflow"}-${id.slice(0, 8)}`;
}
