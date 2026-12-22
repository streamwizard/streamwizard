"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { GitCompare, History, RotateCcw } from "lucide-react";
import { toast } from "sonner";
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
import { restoreRevisionAction } from "@/actions/cms/content";
import { DataList, type DataColumn } from "@/components/shared/data-list";
import { PageHeader } from "@/components/shared/page/page-header";
import { REVISION_KIND_LABELS, type RevisionKind } from "@/lib/cms/revisions/revision-kinds";
import { PageCrumb } from "@/lib/nav/crumbs";
import { formatDateTime, formatRelativeTime } from "@/lib/discord/tickets/tickets";
import { ConfirmButton } from "./confirm-button";
import { useActionTransition } from "@/hooks/use-action-transition";

export interface RevisionRow {
  id: string;
  kind: RevisionKind;
  createdAt: string;
  title: string;
  words: number;
}

export function RestoreButton({
  contentId,
  lockVersion,
  revision,
}: {
  contentId: string;
  lockVersion: number;
  revision: RevisionRow;
}) {
  const router = useRouter();
  const [pending, start] = useActionTransition();
  const restore = () =>
    start(async () => {
      const result = await restoreRevisionAction(contentId, lockVersion, revision.id);
      if (result.error) return void toast.error(result.error);
      toast.success("Restored into the draft. Nothing changed on the site.");
      router.push(`/content/${contentId}`);
      router.refresh();
    });
  return (
    <ConfirmButton
      title="Restore this version?"
      description="It replaces the current draft. The current draft is kept as a revision, so you can go back. The live site doesn't change until you publish."
      confirmLabel="Restore"
      cancelLabel="Cancel"
      onConfirm={restore}
    >
      <Button variant="ghost" size="sm" className="h-11 md:h-8" disabled={pending}>
        <RotateCcw aria-hidden />
        Restore
      </Button>
    </ConfirmButton>
  );
}

export function RevisionList({
  contentId,
  title,
  lockVersion,
  revisions,
}: {
  contentId: string;
  title: string;
  lockVersion: number;
  revisions: RevisionRow[];
}) {
  const columns: DataColumn<RevisionRow>[] = [
    {
      key: "when",
      header: "When",
      mobile: "title",
      cell: (revision) => (
        <time dateTime={revision.createdAt} title={formatDateTime(revision.createdAt)}>
          {formatRelativeTime(revision.createdAt)}
        </time>
      ),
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
      {revisions.length === 0 ? (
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
                  <RestoreButton contentId={contentId} lockVersion={lockVersion} revision={revision} />
                </>
              )}
            />
          </CardContent>
        </Card>
      )}
    </div>
  );
}
