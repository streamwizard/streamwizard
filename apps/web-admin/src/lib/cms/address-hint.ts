/** Under a slug field: the page's address, and what a new slug does to the saved one (null for a new page). */
export function addressHint(folder: "authors" | "categories", slug: string, saved: string | null): string {
  const address = `streamwizard.org/${folder}/${slug || "…"}`;
  return saved === null || !slug || slug === saved ? address : `${address}. The old address will redirect here.`;
}
