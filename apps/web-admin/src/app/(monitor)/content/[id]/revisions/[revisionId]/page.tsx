import { notFound } from "next/navigation";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { getCmsContentForEditor, getCmsRevision } from "@repo/supabase/queries/cms/content";
import { RevisionCompare } from "@/components/content/revision-compare";
import { contentType, draftFromRow } from "@repo/cms/draft/draft-row";
import { loadCmsPeople } from "@/lib/cms/people";
import { compareContent } from "@/lib/cms/revisions/compare-content";
import { draftWriter } from "@/lib/cms/revisions/draft-writer";
import { loadImages, loadNames } from "@/lib/cms/revisions/names";
import { readSnapshot } from "@/lib/cms/revisions/snapshot";
import { isGuid } from "@repo/schemas/ids";

export const dynamic = "force-dynamic";


export default async function RevisionComparePage({ params }: { params: Promise<{ id: string; revisionId: string }> }) {
  const { id, revisionId } = await params;
  if (!isGuid(id) || !isGuid(revisionId)) notFound();
  const [{ data: row, error }, revision] = await Promise.all([
    getCmsContentForEditor(supabaseAdmin, id),
    getCmsRevision(supabaseAdmin, id, revisionId),
  ]);
  if (error) throw error;
  if (revision.error) throw revision.error;
  if (!row || row.deleted_at || !revision.data) notFound();

  const draft = draftFromRow(row);
  const guide = contentType(row) === "guide";
  const version = readSnapshot(revision.data.snapshot, row, draft);
  const diff = compareContent(version.draft, draft, version.otherColumns);
  const writer = draftWriter(row);
  const [personOf, names, images] = await Promise.all([
    loadCmsPeople([revision.data.created_by, writer]),
    loadNames(diff),
    loadImages(diff),
  ]);

  return (
    <RevisionCompare
      contentId={row.id}
      title={row.title.trim() || "Untitled"}
      lockVersion={row.lock_version}
      revision={{
        id: revision.data.id,
        kind: revision.data.kind as "autosave" | "manual" | "publish" | "restore",
        createdAt: revision.data.created_at,
        title: version.draft.title,
        words: version.words,
        person: personOf(revision.data.created_by),
      }}
      diff={diff}
      guide={guide}
      draftPerson={writer === undefined ? undefined : personOf(writer)}
      names={names}
      images={images}
    />
  );
}
