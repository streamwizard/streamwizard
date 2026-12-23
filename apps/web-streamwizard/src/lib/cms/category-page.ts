import { atAddress } from "./list-address";
import type { PublicCategory, PublicTaxonomy } from "./published";

// Pure: what /categories/<slug> says about a category.

export type CategoryWithId = PublicCategory & { id: string };

/** The category that has this address, now or before. */
export function findCategory(taxonomy: PublicTaxonomy, slug: string): CategoryWithId | null {
  const categories = Object.entries(taxonomy.categories).map(([id, category]) => ({ ...category, id }));
  return atAddress(categories, slug);
}

export function categoryDescription({ name, description }: PublicCategory): string {
  return description?.trim() || `Posts and guides about ${name} from StreamWizard.`;
}
