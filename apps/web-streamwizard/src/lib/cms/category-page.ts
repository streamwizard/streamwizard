import type { PublicCategory, PublicTaxonomy } from "./published";

// Pure: what /categories/<slug> says about a category.

export type CategoryWithId = PublicCategory & { id: string };

export function findCategory(taxonomy: PublicTaxonomy, slug: string): CategoryWithId | null {
  const found = Object.entries(taxonomy.categories).find(([, category]) => category.slug === slug);
  return found ? { ...found[1], id: found[0] } : null;
}

export function categoryDescription({ name, description }: PublicCategory): string {
  return description?.trim() || `Posts and guides about ${name} from StreamWizard.`;
}
