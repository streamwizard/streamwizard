import type { ContentCard } from "./published";

/** JSON-LD of a page that lists posts: an index or a category. `cards` are the ones on this page, in order. */
export function collectionPageSchema(
  page: { name: string; path: string; description: string; cards: ContentCard[] },
  absoluteUrl: (path: string) => string,
): Record<string, unknown> {
  const url = absoluteUrl(page.path);
  return {
    "@context": "https://schema.org",
    "@type": "CollectionPage",
    "@id": `${url}#collection`,
    name: `${page.name} – StreamWizard`,
    url,
    inLanguage: "en",
    description: page.description,
    isPartOf: { "@id": absoluteUrl("/#website") },
    mainEntity: {
      "@type": "ItemList",
      itemListElement: page.cards.map((card, position) => ({
        "@type": "ListItem",
        position: position + 1,
        url: absoluteUrl(card.path),
        name: card.title,
      })),
    },
  };
}
