import "server-only";
import { revalidateTag, unstable_cache } from "next/cache";
import { cmsTags } from "@repo/cms";
import { reportError } from "@repo/sentry";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { getLibraryWorkflow, type LibraryWorkflow, listLibraryWorkflows } from "@repo/supabase/queries/workflows/shared";
import { STEP_PRODUCTS } from "@repo/workflows/catalog/types";
import { allSteps, type OutlineStep, outlineOf } from "@repo/workflows/library/outline";
import { productsNeeded, type SharedContent, SharedContentSchema } from "@repo/workflows/library/shared-content";

/**
 * The library of shared workflows, as the public site and the dashboard show
 * it. Everything here is approved and public. The reads are cached until
 * something in the library changes (`clearLibraryCache` here, web-admin
 * through POST /api/revalidate), or an hour passes.
 */

const HOUR = 3600;
const CACHE = { tags: [cmsTags.all, cmsTags.workflows], revalidate: HOUR };

const cachedList = unstable_cache(() => listLibraryWorkflows(supabaseAdmin), ["workflow-library"], CACHE);
const cachedOne = unstable_cache((slug: string) => getLibraryWorkflow(supabaseAdmin, slug), ["workflow-library-one"], CACHE);

/** After something left the library or a maker's name was switched on or off: nobody gets the old copy again. */
export function clearLibraryCache(): void {
  revalidateTag(cmsTags.workflows, { expire: 0 });
}

export type LibraryCard = {
  slug: string;
  name: string;
  description: string;
  maker: string | null;
  publishedAt: string;
  /** The trigger's lucide-react icon. */
  icon: string;
  /** What starts it, in the catalog's words. */
  startsWith: string;
  stepCount: number;
  /** The paid products it needs, by name. */
  needs: string[];
};
export type LibraryPage = LibraryCard & { outline: OutlineStep[] };

/** The stored content, or null (reported) when it doesn't parse: one bad row must not take the library down. */
function readContent(row: LibraryWorkflow): SharedContent | null {
  const content = SharedContentSchema.safeParse(row.content);
  if (content.success) return content.data;
  reportError(content.error, "workflows.library-read", { slug: row.slug });
  return null;
}

function toPage(row: LibraryWorkflow): LibraryPage | null {
  const content = readContent(row);
  if (!content) return null;
  const outline = outlineOf(content);
  const { slug, name, description, maker, publishedAt } = row;
  return {
    slug,
    name,
    description,
    maker,
    publishedAt,
    icon: outline[0]?.icon ?? "",
    startsWith: outline[0]?.label ?? "",
    stepCount: allSteps(outline).length - 1,
    needs: productsNeeded(content.definition).map((product) => STEP_PRODUCTS[product]),
    outline,
  };
}

export async function loadLibrary(): Promise<LibraryCard[]> {
  return (await cachedList()).flatMap((row) => {
    const page = toPage(row);
    if (!page) return [];
    const { outline: _outline, ...card } = page;
    return [card];
  });
}

export async function loadLibraryPage(slug: string): Promise<LibraryPage | null> {
  const row = await cachedOne(slug);
  return row && toPage(row);
}

/** The workflow itself, for making a copy: straight from the database, so one that was just taken down can't be copied. */
export async function loadSharedContent(slug: string): Promise<{ id: string; name: string; content: SharedContent } | null> {
  const row = await getLibraryWorkflow(supabaseAdmin, slug);
  const content = row && readContent(row);
  return row && content ? { id: row.id, name: row.name, content } : null;
}
