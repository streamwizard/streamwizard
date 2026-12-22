import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Button } from "@repo/ui/components/ui/button";
import { cutText } from "@repo/workflows/lib/text";
import { JsonLd } from "@/components/public/seo/json-ld";
import { LibraryFacts } from "@/components/workflows/library/library-cards";
import { WorkflowSteps } from "@/components/workflows/library/workflow-steps";
import { workflowLibraryLink } from "@/lib/constant";
import { absoluteUrl } from "@/lib/seo/seo";
import { type LibraryPage, loadLibraryPage } from "@/lib/workflows/library";
import { sharedSlugSchema } from "@/schemas/workflows";

type Props = { params: Promise<{ slug: string }> };

async function load(params: Props["params"]): Promise<LibraryPage | null> {
  const slug = sharedSlugSchema.safeParse((await params).slug);
  return slug.success ? loadLibraryPage(slug.data) : null;
}

/** Search engines cut a description at about 160 characters. */
const metaDescription = (workflow: LibraryPage) => cutText(workflow.description.replace(/\s+/g, " "), 160);

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const workflow = await load(params);
  if (!workflow) return { title: "Workflow not found", robots: { index: false } };
  return {
    title: `${workflow.name}: Twitch workflow`,
    description: metaDescription(workflow),
    alternates: { canonical: absoluteUrl(`${workflowLibraryLink}/${workflow.slug}`) },
  };
}

export default async function PublicWorkflowPage({ params }: Props) {
  const workflow = await load(params);
  if (!workflow) notFound();
  const url = absoluteUrl(`${workflowLibraryLink}/${workflow.slug}`);

  return (
    <div className="bg-background text-foreground min-h-screen pt-16 pb-24 md:pt-20">
      <JsonLd
        schema={{
          "@context": "https://schema.org",
          "@type": "BreadcrumbList",
          itemListElement: [
            { "@type": "ListItem", position: 1, name: "Home", item: absoluteUrl("/") },
            { "@type": "ListItem", position: 2, name: "Workflow library", item: absoluteUrl(workflowLibraryLink) },
            { "@type": "ListItem", position: 3, name: workflow.name, item: url },
          ],
        }}
      />
      <JsonLd
        schema={{
          "@context": "https://schema.org",
          "@type": "CreativeWork",
          "@id": `${url}#workflow`,
          name: workflow.name,
          description: metaDescription(workflow),
          url,
          dateModified: workflow.publishedAt,
          isPartOf: { "@id": absoluteUrl(`${workflowLibraryLink}#collection`) },
          publisher: { "@id": absoluteUrl("/#organization") },
          ...(workflow.maker ? { creator: { "@type": "Person", name: workflow.maker } } : {}),
        }}
      />
      <article className="container mx-auto max-w-3xl space-y-10 px-4">
        <header className="space-y-4">
          <Link href={workflowLibraryLink} className="text-muted-foreground text-sm hover:underline">
            Workflow library
          </Link>
          <h1 className="text-3xl font-bold tracking-tight [overflow-wrap:anywhere] sm:text-4xl">{workflow.name}</h1>
          <p className="text-muted-foreground text-lg whitespace-pre-line [overflow-wrap:anywhere]">{workflow.description}</p>
          <LibraryFacts workflow={workflow} />
          <div className="space-y-2 pt-2">
            <Button asChild size="lg">
              <Link href={`/dashboard/workflows/library/${workflow.slug}`}>Use this workflow</Link>
            </Button>
            <p className="text-muted-foreground text-sm">You need a StreamWizard account, which is free. You get your own copy, switched off until you say so.</p>
          </div>
        </header>
        <section className="space-y-4">
          <h2 className="text-xl font-semibold">What it does, step by step</h2>
          <WorkflowSteps steps={workflow.outline} />
        </section>
      </article>
    </div>
  );
}
