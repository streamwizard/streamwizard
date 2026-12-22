import { supabaseAdmin } from "@repo/supabase/next/admin";
import { listPublishedShared } from "@repo/supabase/queries/workflows/shared";
import type { Metadata } from "next";
import { PageHeader } from "@/components/shared/page/page-header";
import { PublishedList } from "@/components/workflow-library/published-list";
import { env } from "@/lib/env";
import { formatDate } from "@/lib/format";

export const metadata: Metadata = { title: "Workflows in the library" };
export const dynamic = "force-dynamic";

export default async function PublishedWorkflowsPage() {
  const published = await listPublishedShared(supabaseAdmin);
  return (
    <div className="space-y-6">
      <PageHeader title="Workflow review" description={published.length === 0 ? "The library is empty." : `${published.length} in the public library.`} />
      {published.length > 0 && (
        <PublishedList
          items={published.map(({ id, slug, name, publishedAt, maker }) => ({
            id,
            name,
            published: formatDate(publishedAt),
            maker,
            url: env.CMS_SITE_URL ? new URL(`/workflows/${slug}`, env.CMS_SITE_URL).toString() : null,
          }))}
        />
      )}
    </div>
  );
}
