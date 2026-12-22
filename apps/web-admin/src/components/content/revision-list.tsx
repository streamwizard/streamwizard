"use client";

import Link from "next/link";
import { GitCompare, History } from "lucide-react";
import type { EditLock } from "@repo/cms/edit-lock";
import {
  Badge,
  Button,
  Card,
  CardContent,
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@repo/ui";
import { DataList, type DataColumn } from "@/components/shared/data-list";
import { PageHeader } from "@/components/shared/page/page-header";
import type { CmsPerson } from "@/types/cms";
import { REVISION_KIND_LABELS, type RevisionKind } from "@/lib/cms/revisions/revision-kinds";
import { PageCrumb } from "@/lib/nav/crumbs";
import { LocalTime } from "@/components/shared/local-time";
import { EditLockBanner } from "./edit-lock-banner";
import { PersonName } from "./person-name";
import { RevisionPager } from "./revisions/revision-pager";
import { RestoreButton } from "./restore-button";

export interface RevisionRow {
  id: string;
  kind: RevisionKind;
  createdAt: string;
  title: string;
  words: number;
  /** Who the version is credited to. Null when it doesn't say. */
  person: CmsPerson | null;
  /** The name of the AI agent that made it, for that person. Null for a version a person made. */
  agent: string | null;
}

export function RevisionList({
  contentId,
  title,
  lockVersion,
  lock,
  revisions,
  page,
  hasOlder,
}: {
  contentId: string;
  title: string;
  lockVersion: number;
  /** Why no version can be restored now. */
  lock: EditLock | null;
  revisions: RevisionRow[];
  page: number;
  hasOlder: boolean;
}) {
  const columns: DataColumn<RevisionRow>[] = [
    {
      key: "when",
      header: "When",
      mobile: "title",
      cell: (revision) => <LocalTime iso={revision.createdAt} format="relative" />,
    },
    {
      key: "kind",
      header: "Kind",
      mobile: "badge",
      cell: (revision) => (
        <Badge variant={revision.kind === "publish" ? "default" : "outline"} className="text-xs">
          {REVISION_KIND_LABELS[revision.kind]}
        </Badge>
      ),
    },
    {
      key: "person",
      header: "By",
      cell: (revision) => <PersonName person={revision.person} agent={revision.agent} />,
    },
    {
      key: "title",
      header: "Title then",
      className: "max-w-80 truncate",
      cell: (revision) => revision.title || "Untitled",
    },
    {
      key: "words",
      header: "Words",
      className: "tabular-nums text-muted-foreground",
      cell: (revision) => revision.words,
    },
  ];

  return (
    <div className="flex flex-col gap-6">
      <PageCrumb label={title} href={`/content/${contentId}`} />
      <PageCrumb label="Revisions" href={`/content/${contentId}/revisions`} />
      <PageHeader
        title="Revisions"
        description={`${title}. Earlier versions of the draft: one per 10 minutes of writing, and one before someone else edits it or most of the text goes. Saved versions and publishes are all kept.`}
      />
      {lock?.readOnly && <EditLockBanner contentId={contentId} reason={lock.reason} />}
      {revisions.length === 0 && page === 1 ? (
        <Empty className="border">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <History />
            </EmptyMedia>
            <EmptyTitle>No revisions yet</EmptyTitle>
            <EmptyDescription>They appear once you start editing.</EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <Card className="py-0">
          <CardContent className="px-0 sm:px-2">
            <DataList
              rows={revisions}
              rowKey={(revision) => revision.id}
              columns={columns}
              actions={(revision) => (
                <>
                  <Button variant="ghost" size="sm" className="h-11 md:h-8" asChild>
                    <Link href={`/content/${contentId}/revisions/${revision.id}`}>
                      <GitCompare aria-hidden />
                      Compare
                    </Link>
                  </Button>
                  {!lock?.readOnly && <RestoreButton contentId={contentId} lockVersion={lockVersion} revision={revision} />}
                </>
              )}
            />
          </CardContent>
        </Card>
      )}
      <RevisionPager contentId={contentId} page={page} hasOlder={hasOlder} />
    </div>
  );
}
