import type { Metadata } from "next";
import { PageHero } from "@/components/public/common/page-hero";
import { JsonLd } from "@/components/public/seo/json-ld";
import { LibraryCards } from "@/components/workflows/library/library-cards";
import { workflowLibraryLink } from "@/lib/constant";
import { absoluteUrl, breadcrumbSchema } from "@/lib/seo/seo";
import { loadLibrary } from "@/lib/workflows/library";

const NAME = "Workflow library";
const DESCRIPTION =
  "Free Twitch workflows made and shared by streamers: thank raiders, answer chat commands, react on your overlay. Copy one and make it yours.";

export async function generateMetadata(): Promise<Metadata> {
  const workflows = await loadLibrary();
  return {
    title: "Twitch workflow library",
    description: DESCRIPTION,
    alternates: { canonical: absoluteUrl(workflowLibraryLink) },
    // Nothing to read here until the first one is in.
    ...(workflows.length === 0 ? { robots: { index: false, follow: true } } : {}),
  };
}

export default async function PublicWorkflowsPage() {
  const workflows = await loadLibrary();
  return (
    <div className="bg-background text-foreground min-h-screen pb-24">
      <JsonLd schema={breadcrumbSchema(NAME, workflowLibraryLink)} />
      <JsonLd
        schema={{
          "@context": "https://schema.org",
          "@type": "CollectionPage",
          "@id": absoluteUrl(`${workflowLibraryLink}#collection`),
          name: `${NAME} – StreamWizard`,
          url: absoluteUrl(workflowLibraryLink),
          inLanguage: "en",
          description: DESCRIPTION,
          isPartOf: { "@id": absoluteUrl("/#website") },
          mainEntity: {
            "@type": "ItemList",
            itemListElement: workflows.map((workflow, index) => ({
              "@type": "ListItem",
              position: index + 1,
              url: absoluteUrl(`${workflowLibraryLink}/${workflow.slug}`),
              name: workflow.name,
            })),
          },
        }}
      />
      <PageHero
        eyebrow={NAME}
        title="Your stream reacts. You keep playing."
        lede="Workflows made by other streamers. Read exactly what one does, copy it, fill in your own things."
      />
      <div className="container mx-auto mt-12 max-w-4xl px-4">
        {workflows.length > 0 ? (
          <LibraryCards workflows={workflows} basePath={workflowLibraryLink} />
        ) : (
          <p className="text-muted-foreground rounded-xl border border-dashed p-8 text-center">Nothing shared yet. The first ones are on their way.</p>
        )}
      </div>
    </div>
  );
}
