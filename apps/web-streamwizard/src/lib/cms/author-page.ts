import { authorPath } from "@repo/cms";
import { atAddress } from "./list-address";
import { authorPerson } from "./article-schema";
import type { PublicAuthor, PublicTaxonomy } from "./published";

// Pure: what /authors/<slug> says about an author.

export type AuthorWithPage = PublicAuthor & Required<Pick<PublicAuthor, "profile">>;

const hasPage = (author: PublicAuthor): author is AuthorWithPage => author.profile !== undefined;

/** Authors with a page: every one that isn't deleted. */
export function authorsWithPage(taxonomy: PublicTaxonomy): AuthorWithPage[] {
  return Object.values(taxonomy.authors).filter(hasPage);
}

/** The author who has this address, now or before. A deleted one has none. */
export function findAuthor(taxonomy: PublicTaxonomy, slug: string): AuthorWithPage | null {
  return atAddress(authorsWithPage(taxonomy), slug);
}

export function authorDescription(author: AuthorWithPage): string {
  return author.profile.bio?.trim() || `Posts and guides ${author.name} wrote for StreamWizard.`;
}

export function authorPageSchema(
  author: AuthorWithPage,
  urls: { absoluteUrl: (path: string) => string; imageUrl: (key: string) => string },
): Record<string, unknown> {
  const url = urls.absoluteUrl(authorPath(author.slug));
  const bio = author.profile.bio?.trim();
  return {
    "@context": "https://schema.org",
    "@type": "ProfilePage",
    "@id": `${url}#profile`,
    url,
    name: author.name,
    inLanguage: "en",
    isPartOf: { "@id": urls.absoluteUrl("/#website") },
    mainEntity: {
      ...authorPerson(author, urls.absoluteUrl),
      ...(author.roleTitle ? { jobTitle: author.roleTitle } : {}),
      ...(bio ? { description: bio } : {}),
      ...(author.avatarKey ? { image: urls.imageUrl(author.avatarKey) } : {}),
    },
  };
}
