import { notFound } from "next/navigation";
import { rowHasFutureBody } from "@repo/cms/draft/draft-row";
import { editLock } from "@repo/cms/edit-lock";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { getCmsContentForEditor } from "@repo/supabase/queries/cms/content";
import { listCmsRevisions } from "@repo/supabase/queries/cms/revisions";
import { RevisionList } from "@/components/content/revision-list";
import { loadCmsPeople } from "@/lib/cms/people";
import type { RevisionKind } from "@/lib/cms/revisions/revision-kinds";
import { isGuid } from "@repo/schemas/ids";

export const dynamic = "force-dynamic";


const PAGE_SIZE = 50;

export default async function RevisionsPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ page?: string }>;
}) {
  const [{ id }, query] = await Promise.all([params, searchParams]);
  if (!isGuid(id)) notFound();
  const page = Math.max(1, Number.parseInt(query.page ?? "1", 10) || 1);
  const [{ data: row, error }, revisions] = await Promise.all([
    getCmsContentForEditor(supabaseAdmin, id),
    listCmsRevisions(supabaseAdmin, id, page, PAGE_SIZE),
  ]);
  if (error) throw error;
  if (revisions.error) throw revisions.error;
  if (!row) notFound();
  const shown = (revisions.data ?? []).slice(0, PAGE_SIZE);
  const personOf = await loadCmsPeople(shown.map((revision) => revision.created_by));

  return (
    <RevisionList
      contentId={row.id}
      title={row.title.trim() || "Untitled"}
      lockVersion={row.lock_version}
      lock={editLock({ inTrash: row.deleted_at !== null, newer: rowHasFutureBody(row), conflict: false })}
      page={page}
      hasOlder={(revisions.data ?? []).length > PAGE_SIZE}
      revisions={shown.map((revision) => ({
        id: revision.id,
        kind: revision.kind as RevisionKind,
        createdAt: revision.created_at,
        title: (revision.title as string | null) ?? "",
        words: Number(revision.word_count ?? 0),
        person: personOf(revision.created_by),
        agent: revision.agent_name,
      }))}
    />
  );
}
