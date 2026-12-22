import { Suspense } from "react";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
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
import { indexPage, indexPageHref, parsePageNumber } from "@/lib/cms/index-pages";
import { getPublicTaxonomy, listPublishedPosts } from "@/lib/cms/public";
import { CONTENT_SECTION_NAMES, toCard } from "@/lib/cms/published";
import { absoluteUrl, breadcrumbSchema } from "@/lib/seo/seo";
import { ChallengeCard } from "@/components/public/minecraft/challenge-card";
import { MoreComingTile } from "@/components/public/minecraft/more-coming-tile";
import { PixelHorizon } from "@/components/public/minecraft/pixel-horizon";
import { AnimatedGrid } from "./animated-grid";
import { ContentCard } from "./content-card";
import { ContentEmptyState } from "./content-empty-state";
import { ContentIndexSkeleton } from "./content-grid-skeleton";
import { ContentHub } from "./content-hub";
import { ContentPagination } from "./content-pagination";
import { FeaturedPost } from "./featured-post";

// /blog, /guides and /minecraft-challenges: every published post of one type,
// pinned first, with a featured post on top and search and filters from the
// URL (lib/cms/filters), cut into pages (lib/cms/index-pages). Filtering and
// paging run over the cached list, so they never read the database again.
// Challenges get their own cards, no featured post, a blocky skyline under the
// headline, and the toolbar only once there are enough of them to need it.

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

async function loadIndex(type: ContentType, searchParams: RawSearchParams) {
  const [rows, taxonomy] = await Promise.all([listPublishedPosts(type), getPublicTaxonomy()]);
  const cards = rows.map((row) => toCard(row, taxonomy, cmsImageUrl));
  const copy = INDEX_COPY[type];
  const facets = facetsFor(cards);
  const toolbar = cards.length >= copy.filtersFrom;
  const filters = toolbar ? parseContentFilters(searchParams, type, facets) : NO_FILTERS;
  const filtered = hasActiveFilters(filters);
  const results = filterCards(cards, filters);
  const featured = filtered || !copy.featured ? null : pickFeatured(cards);
  const view = indexPage(results, featured, parsePageNumber(searchParams));
  return { cards, facets, toolbar, filters, filtered, results, view };
}

/**
 * A filtered view is a view of the index, not a page of its own: kept out of
 * search results. Page 2 and up are pages of their own, each its own
 * canonical, or search engines would never list what's on them.
 */
export async function contentIndexMetadata(type: ContentType, params: RawSearchParams): Promise<Metadata> {
  const path = contentIndexPath(type);
  const name = INDEX_COPY[type].name;
  const filtered = FILTER_PARAMS.some((key) => params[key] !== undefined);
  let page = 1;
  if (params.page !== undefined) {
    const { view } = await loadIndex(type, params);
    // `robots: null`: Next adds its own noindex on a 404 (see app/not-found.tsx).
    if (!view) return { title: "Page not found", robots: null };
    page = view.page;
  }
  return {
    title: page > 1 ? `${name}, page ${page}` : name,
    description: INDEX_COPY[type].description,
    alternates: { canonical: absoluteUrl(filtered ? path : indexPageHref(path, NO_FILTERS, page)) },
    ...(filtered ? { robots: { index: false, follow: true } } : {}),
  };
}

/**
 * The page number is checked before the skeleton goes out: once a response
 * has started streaming its status is 200 for good, and a page that doesn't
 * exist has to be a real 404. For the same reason these routes have no
 * loading.tsx, which would start the stream before this runs.
 */
export async function ContentIndex({ type, searchParams }: { type: ContentType; searchParams: RawSearchParams }) {
  const index = loadIndex(type, searchParams);
  if (searchParams.page !== undefined && !(await index).view) notFound();
  return (
    <Suspense fallback={<ContentIndexSkeleton />}>
      <ContentIndexView type={type} index={index} />
    </Suspense>
  );
}

async function ContentIndexView({ type, index }: { type: ContentType; index: ReturnType<typeof loadIndex> }) {
  const { cards, facets, toolbar, filters, filtered, results, view } = await index;
  if (!view) notFound();
  const copy = INDEX_COPY[type];
  const path = contentIndexPath(type);
  const challenge = type === "challenge";
  const { featured, grid, page, pageCount } = view;
  const pageUrl = absoluteUrl(indexPageHref(path, NO_FILTERS, page));
  const onPage = new Set([featured, ...grid].map((card) => card?.id));
  const Card = challenge ? ChallengeCard : ContentCard;
  const items = grid.map((card) => ({ key: card.id, node: <Card card={card} headingLevel={3} /> }));
  if (challenge && !filtered && page === pageCount) items.push({ key: "more-coming", node: <MoreComingTile /> });
  const gridView = (
    <div className="flex flex-col gap-12">
      {featured && <FeaturedPost card={featured} />}
      {items.length > 0 && (
        <section aria-labelledby="content-grid-heading">
          <h2 id="content-grid-heading" className={featured ? "mb-6 text-xl font-semibold tracking-tight" : "sr-only"}>
            {featured ? copy.rest : `${copy.name} results`}
          </h2>
          {/* Keyed: the grid animates between filters, a new page just replaces it. */}
          <AnimatedGrid key={page} className="relative grid gap-6 sm:grid-cols-2 lg:grid-cols-3" items={items} />
        </section>
      )}
      <ContentPagination
        label={`${copy.name} pages`}
        page={page}
        pageCount={pageCount}
        hrefFor={(number) => indexPageHref(path, filters, number)}
      />
    </div>
  );

  return (
    <div className="min-h-screen bg-background text-foreground">
      <JsonLd schema={breadcrumbSchema(copy.name, path)} />
      <JsonLd
        schema={{
          "@context": "https://schema.org",
          "@type": "CollectionPage",
          "@id": `${pageUrl}#collection`,
          name: `${copy.name} – StreamWizard`,
          url: pageUrl,
          inLanguage: "en",
          description: copy.description,
          isPartOf: { "@id": absoluteUrl("/#website") },
          mainEntity: {
            "@type": "ItemList",
            itemListElement: cards
              .filter((card) => onPage.has(card.id))
              .map((card, position) => ({
                "@type": "ListItem",
                position: position + 1,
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
