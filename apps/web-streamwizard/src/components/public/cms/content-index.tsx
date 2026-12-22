import type { Metadata } from "next";
import { contentIndexPath, type ContentType } from "@repo/cms";
import { JsonLd } from "@/components/public/seo/json-ld";
import {
  facetsFor,
  filterCards,
  filtersHref,
  hasActiveFilters,
  NO_FILTERS,
  parseContentFilters,
  pickFeatured,
  type RawSearchParams,
} from "@/lib/cms/filters";
import { cmsImageUrl } from "@/lib/cms/images";
import { getPublicTaxonomy, listPublishedPosts } from "@/lib/cms/public";
import { CONTENT_SECTION_NAMES, toCard } from "@/lib/cms/published";
import { absoluteUrl, breadcrumbSchema } from "@/lib/seo/seo";
import { ChallengeCard } from "@/components/public/minecraft/challenge-card";
import { MoreComingTile } from "@/components/public/minecraft/more-coming-tile";
import { PixelHorizon } from "@/components/public/minecraft/pixel-horizon";
import { AnimatedGrid } from "./animated-grid";
import { ContentCard } from "./content-card";
import { ContentEmptyState } from "./content-empty-state";
import { ContentHub } from "./content-hub";
import { FeaturedPost } from "./featured-post";

// /blog, /guides and /minecraft-challenges: every published post of one type,
// pinned first, with a featured post on top and search and filters from the
// URL (lib/cms/filters). Filtering runs over the cached list, so it never
// reads the database again. Challenges get their own cards, no featured post,
// a blocky skyline under the headline, and the toolbar only once there are
// enough of them to need it.

export const INDEX_COPY: Record<
  ContentType,
  {
    name: string;
    eyebrow: string;
    title: string;
    description: string;
    empty: string;
    noun: { one: string; many: string };
    rest: string;
    /** Show the search and filters from this many items on. */
    filtersFrom: number;
    featured: boolean;
  }
> = {
  blog: {
    name: CONTENT_SECTION_NAMES.blog,
    eyebrow: "Blog",
    title: "Notes from building StreamWizard",
    description: "What we shipped, why we built it that way, and what we learned about streaming along the way.",
    empty: "Nothing posted yet. The first one is on its way.",
    noun: { one: "post", many: "posts" },
    rest: "More posts",
    filtersFrom: 1,
    featured: true,
  },
  guide: {
    name: CONTENT_SECTION_NAMES.guide,
    eyebrow: "Guides",
    title: "Set it up once. Stream with it every night.",
    description: "Step-by-step guides for overlays, alerts, clips and Cloud OBS, written by the people who built them.",
    empty: "No guides yet. The first ones are being written.",
    noun: { one: "guide", many: "guides" },
    rest: "More guides",
    filtersFrom: 1,
    featured: true,
  },
  challenge: {
    name: CONTENT_SECTION_NAMES.challenge,
    eyebrow: "Minecraft, but…",
    title: "Minecraft challenges that fight back",
    description:
      "Free Paper plugins and Fabric mods that twist the rules of Minecraft for your next stream. Download the jar, drop it in, type /challenge start.",
    empty: "No challenges out yet. The first one is still smelting.",
    noun: { one: "challenge", many: "challenges" },
    rest: "More challenges",
    filtersFrom: 7,
    featured: false,
  },
};

const FILTER_PARAMS = ["q", "category", "tag", "level"];

/** A filtered view is a view of the index, not a page of its own: kept out of search results. */
export function contentIndexMetadata(type: ContentType, params: RawSearchParams): Metadata {
  const path = contentIndexPath(type);
  const filtered = FILTER_PARAMS.some((key) => params[key] !== undefined);
  return {
    title: INDEX_COPY[type].name,
    description: INDEX_COPY[type].description,
    alternates: { canonical: absoluteUrl(path) },
    ...(filtered ? { robots: { index: false, follow: true } } : {}),
  };
}

export async function ContentIndex({ type, searchParams }: { type: ContentType; searchParams: RawSearchParams }) {
  const [rows, taxonomy] = await Promise.all([listPublishedPosts(type), getPublicTaxonomy()]);
  const cards = rows.map((row) => toCard(row, taxonomy, cmsImageUrl));
  const copy = INDEX_COPY[type];
  const path = contentIndexPath(type);

  const challenge = type === "challenge";
  const facets = facetsFor(cards);
  const toolbar = cards.length >= copy.filtersFrom;
  const filters = toolbar ? parseContentFilters(searchParams, type, facets) : NO_FILTERS;
  const filtered = hasActiveFilters(filters);
  const results = filterCards(cards, filters);
  const featured = filtered || !copy.featured ? null : pickFeatured(cards);
  const grid = featured ? results.filter((card) => card.id !== featured.id) : results;
  const Card = challenge ? ChallengeCard : ContentCard;
  const items = grid.map((card) => ({ key: card.id, node: <Card card={card} headingLevel={3} /> }));
  if (challenge && !filtered) items.push({ key: "more-coming", node: <MoreComingTile /> });
  const gridView = (
    <div className="flex flex-col gap-12">
      {featured && <FeaturedPost card={featured} />}
      {items.length > 0 && (
        <section aria-labelledby="content-grid-heading">
          <h2 id="content-grid-heading" className={featured ? "mb-6 text-xl font-semibold tracking-tight" : "sr-only"}>
            {featured ? copy.rest : `${copy.name} results`}
          </h2>
          <AnimatedGrid className="relative grid gap-6 sm:grid-cols-2 lg:grid-cols-3" items={items} />
        </section>
      )}
    </div>
  );

  return (
    <div className="min-h-screen bg-background text-foreground">
      <JsonLd schema={breadcrumbSchema(copy.name, path)} />
      <JsonLd
        schema={{
          "@context": "https://schema.org",
          "@type": "CollectionPage",
          "@id": absoluteUrl(`${path}#collection`),
          name: `${copy.name} – StreamWizard`,
          url: absoluteUrl(path),
          inLanguage: "en",
          description: copy.description,
          isPartOf: { "@id": absoluteUrl("/#website") },
          mainEntity: {
            "@type": "ItemList",
            itemListElement: cards.map((card, index) => ({
              "@type": "ListItem",
              position: index + 1,
              url: absoluteUrl(card.path),
              name: card.title,
            })),
          },
        }}
      />
      <section className={challenge ? "relative overflow-hidden pt-16 pb-20 md:pt-20 md:pb-24" : "pt-16 md:pt-20"}>
        {challenge && (
          <PixelHorizon className="pointer-events-none absolute inset-x-0 bottom-0 h-16 w-full [mask-image:linear-gradient(to_right,transparent,black_20%,black_80%,transparent)] md:h-20" />
        )}
        <div className="container relative mx-auto px-4">
          <div className="mx-auto max-w-3xl text-center">
            <p className="font-mono text-xs uppercase tracking-widest text-muted-foreground dark:text-purple-300">{copy.eyebrow}</p>
            <h1 className="mt-3 text-balance text-4xl font-bold tracking-tight sm:text-5xl">{copy.title}</h1>
            <p className="mx-auto mt-6 max-w-2xl text-lg text-muted-foreground">{copy.description}</p>
          </div>
        </div>
      </section>

      <section className="container mx-auto px-4 py-16">
        {cards.length === 0 ? (
          <p className="mx-auto max-w-md rounded-2xl border border-dashed border-foreground/[0.12] p-10 text-center text-muted-foreground">
            {copy.empty}
          </p>
        ) : toolbar ? (
          <ContentHub
            type={type}
            path={path}
            filters={filters}
            facets={facets}
            resultCount={results.length}
            total={cards.length}
            noun={copy.noun}
          >
            {results.length === 0 ? (
              <ContentEmptyState noun={copy.noun.many} clearHref={filtersHref(path, NO_FILTERS)} />
            ) : (
              gridView
            )}
          </ContentHub>
        ) : (
          gridView
        )}
      </section>
    </div>
  );
}
