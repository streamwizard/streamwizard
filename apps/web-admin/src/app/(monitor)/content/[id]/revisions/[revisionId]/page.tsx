import { notFound, redirect } from "next/navigation";
import { RevisionCompare } from "@/components/content/revision-compare";
import { CONTENT_TYPES } from "@repo/cms";
import { contentType, rowHasFutureBody } from "@repo/cms/draft/draft-row";
import { editLock } from "@repo/cms/edit-lock";
import { loadCmsPeople } from "@/lib/cms/people";
import { compareContent } from "@/lib/cms/revisions/compare-content";
import { loadDraftImages } from "@/lib/cms/media/draft-images";
import { draftWriter } from "@/lib/cms/revisions/draft-writer";
import { loadVersion } from "@/lib/cms/revisions/load-version";
import { loadImages, loadNames } from "@/lib/cms/revisions/names";
import { LIVE_VERSION, PLANNED_VERSION, type RevisionKind } from "@/lib/cms/revisions/revision-kinds";
import { isGuid } from "@repo/schemas/ids";

export const dynamic = "force-dynamic";


export default async function RevisionComparePage({ params }: { params: Promise<{ id: string; revisionId: string }> }) {
  const { id, revisionId } = await params;
  const named = revisionId === LIVE_VERSION || revisionId === PLANNED_VERSION;
  if (!isGuid(id) || (!named && !isGuid(revisionId))) notFound();
  const loaded = await loadVersion(id, revisionId);
  // Taken off the site in the meantime, or the update isn't planned anymore: the versions are still there.
  if (!loaded) return named ? redirect(`/content/${id}/revisions`) : notFound();

  const { row, draft, revision, version, live, planned } = loaded;
  const diff = compareContent(version.draft, draft, version.otherColumns);
  const writer = planned ? planned.created_by : draftWriter(row);
  const [personOf, names, images, parts] = await Promise.all([
    loadCmsPeople([revision.created_by, writer]),
    loadNames(diff),
    loadImages(diff),
    loadDraftImages(version.draft),
  ]);

  return (
    <RevisionCompare
      contentId={row.id}
      title={row.title.trim() || "Untitled"}
      lockVersion={row.lock_version}
      lock={editLock({ inTrash: row.deleted_at !== null, newer: rowHasFutureBody(row), conflict: false })}
      live={live}
      planned={planned !== null}
      hasPlanned={row.planned_revision_id !== null}
      goesLiveAt={planned || row.status === "scheduled" ? row.publish_at : null}
      revision={{
        id: revision.id,
        kind: revision.kind as RevisionKind,
        createdAt: revision.created_at,
        title: version.draft.title,
        words: version.words,
        person: personOf(revision.created_by),
        agent: revision.agent_name,
      }}
      version={parts}
      diff={diff}
      guide={CONTENT_TYPES[contentType(row)].hasSections}
      draftPerson={writer === undefined ? undefined : personOf(writer)}
      names={names}
      images={images}
    />
  );
}
