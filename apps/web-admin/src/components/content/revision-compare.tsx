import Link from "next/link";
import { ArrowLeft, Check } from "lucide-react";
import type { EditLock } from "@repo/cms/edit-lock";
import { Button } from "@repo/ui/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@repo/ui/components/ui/empty";
import { PageHeader } from "@/components/shared/page/page-header";
import type { ContentDiff } from "@/lib/cms/revisions/compare-content";
import { LIVE_VERSION, REVISION_KIND_LABELS, REVISION_PERSON_LABELS } from "@/lib/cms/revisions/revision-kinds";
import { PageCrumb } from "@/lib/nav/crumbs";
import { LocalTime } from "@/components/shared/local-time";
import { cn } from "@/lib/utils";
import type { RevisionImages, RevisionNames } from "@/lib/cms/revisions/names";
import type { CmsPerson } from "@/types/cms";
import { DiscardButton } from "./discard-button";
import { EditLockBanner } from "./edit-lock-banner";
import { PersonName } from "./person-name";
import { ContentChanges, type VersionParts } from "./revisions/content-changes";
import { RestoreButton } from "./restore-button";
import type { RevisionRow } from "./revision-list";

// One revision next to the current draft: what was there then (struck through)
// and what's there now (underlined), settings included.

function Side({
  label,
  verb,
  person,
  agent,
  className,
}: {
  label: string;
  verb: string;
  person: CmsPerson | null;
  agent?: string | null;
  className?: string;
}) {
  return (
    <p className="flex flex-wrap items-center gap-2">
      <span className={cn("rounded-sm px-1", className)}>{label}</span>
      <span className="text-muted-foreground">{verb}</span>
      <PersonName person={person} agent={agent} />
    </p>
  );
}

export function RevisionCompare({
  contentId,
  title,
  lockVersion,
  lock,
  live,
  goesLiveAt,
  revision,
  version,
  diff,
  guide,
  draftPerson,
  names,
  images,
}: {
  contentId: string;
  title: string;
  lockVersion: number;
  /** Why nothing can be brought back now. */
  lock: EditLock | null;
  /** The version is the one that is on the site. */
  live: boolean;
  /** When a scheduled post goes live. */
  goesLiveAt: string | null;
  revision: RevisionRow;
  version: Pick<VersionParts, "draft" | "images">;
  diff: ContentDiff;
  guide: boolean;
  /** Who wrote what is in the draft now. Undefined when that isn't stored. */
  draftPerson: CmsPerson | null | undefined;
  names: RevisionNames;
  images: RevisionImages;
}) {
  const editable = !lock?.readOnly;
  return (
    <div className="flex flex-col gap-6">
      <PageCrumb label={title} href={`/content/${contentId}`} />
      <PageCrumb label="Revisions" href={`/content/${contentId}/revisions`} />
      <PageCrumb label="Compare" href={`/content/${contentId}/revisions/${live ? LIVE_VERSION : revision.id}`} />
      <PageHeader
        title={live ? "What changed since publishing" : "Compare with the draft"}
        description={
          <>
            {REVISION_KIND_LABELS[revision.kind]}, <LocalTime iso={revision.createdAt} format="relative" /> (
            <LocalTime iso={revision.createdAt} />
            ). Red {live ? "is on the site" : "was in that version"}, green is in the draft now.
          </>
        }
      >
        <Button variant="ghost" size="sm" className="h-11 md:h-8" asChild>
          <Link href={`/content/${contentId}/revisions`}>
            <ArrowLeft aria-hidden />
            All revisions
          </Link>
        </Button>
        {editable && !live && <RestoreButton contentId={contentId} lockVersion={lockVersion} revision={revision} />}
        {editable && live && diff.changed && <DiscardButton contentId={contentId} lockVersion={lockVersion} />}
      </PageHeader>
      {lock?.readOnly && <EditLockBanner contentId={contentId} reason={lock.reason} />}

      <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-sm">
        <Side
          label={live ? "On the site" : "That version"}
          verb={REVISION_PERSON_LABELS[revision.kind]}
          person={revision.person}
          agent={revision.agent}
          className="bg-destructive/15 line-through decoration-destructive"
        />
        {draftPerson !== undefined && (
          <Side label="Draft now" verb="last edited by" person={draftPerson} className="bg-added/20 underline decoration-added decoration-2 underline-offset-2" />
        )}
      </div>

      {goesLiveAt && diff.changed && (
        <p className="text-sm text-muted-foreground">
          This post is scheduled, so what you bring back goes live on <LocalTime iso={goesLiveAt} />.
        </p>
      )}

      {diff.changed ? (
        <ContentChanges
          version={editable ? { ...version, contentId, versionOf: live ? null : revision.createdAt } : undefined}
          diff={diff}
          guide={guide}
          names={names}
          images={images}
        />
      ) : (
        <Empty className="border">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <Check />
            </EmptyMedia>
            <EmptyTitle>No changes</EmptyTitle>
            <EmptyDescription>
              {live
                ? "Your draft is what's on the site, settings included."
                : "These two are the same, settings included."}
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      )}
    </div>
  );
}
