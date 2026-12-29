"use client";

import { useState, type RefObject } from "react";
import { useRouter } from "next/navigation";
import { PanelRight } from "lucide-react";
import { toast } from "sonner";
import { contentPath } from "@repo/cms";
import { Button } from "@repo/ui";
import type { useActionTransition } from "@/hooks/use-action-transition";
import { useDiscardChanges } from "@/hooks/use-discard-changes";
import { useDuplicateContent } from "@/hooks/use-duplicate-content";
import type { useEditLock } from "@/hooks/use-edit-lock";
import type { usePostSaves } from "@/hooks/use-post-saves";
import { CONTENT_TYPE_LABELS } from "@/lib/cms/content-types";
import type { ContentDraft } from "@/lib/cms/draft";
import { DiscardDialog } from "../../discard-dialog";
import type { ContentEditorProps } from "../content-editor";
import { TrashDialog } from "../dialogs/trash-dialog";
import { ReadingTime } from "../draft-overview";
import { PostStatus } from "../post-status";
import { PreviewMenu } from "../preview/preview-menu";
import { ProposedChanges } from "../proposals/proposed-changes";
import { PublishControls } from "../publish-controls";
import type { PublishDialogs } from "../publish-dialogs";
import { ReviewMenu } from "../review-menu";
import { UnpublishedChanges } from "../unpublished-changes";
import { BarStatus } from "./bar-status";
import { CommentsButton } from "./comments-button";
import { BarExtra, EditorBar } from "./editor-bar";
import { FocusButton } from "./focus-button";
import { MoreMenu } from "./more-menu";
import { OthersHere } from "./others-here";

interface EditorHeaderProps {
  /** The post as the page opened it. */
  post: ContentEditorProps;
  /** Its text as it is on screen. */
  draft: ContentDraft;
  saving: ReturnType<typeof usePostSaves>;
  lock: ReturnType<ReturnType<typeof useEditLock>["lockWith"]>;
  readOnly: boolean;
  /** An action on the whole post is going on, here or from a shortcut. */
  pending: boolean;
  start: ReturnType<typeof useActionTransition>[1];
  /** Whether the text differs from the live copy, and from the planned update. */
  changes: { unpublished: boolean; sincePlanned: boolean };
  /** What to say about an address that another post had before. */
  movedSlugNote: string | null;
  publishDialogs: RefObject<PublishDialogs | null>;
  /** How many comments are open. Null when that isn't known yet. */
  openComments: number | null;
  onComments: () => void;
  previewShows: boolean;
  onPreview: (show: boolean) => void;
  onFocus: (focused: boolean) => void;
  /** Whether changes are marked in the text. Null for a post that isn't on the site. */
  marks: boolean | null;
  onMarks: (on: boolean) => void;
  onSaveVersion: () => void;
  onFind: () => void;
}

/** The bar above the text: how the post stands, and everything that can be done with the whole post. */
export function EditorHeader({
  post,
  draft,
  saving,
  lock,
  readOnly,
  pending,
  start,
  changes,
  movedSlugNote,
  publishDialogs,
  openComments,
  onComments,
  previewShows,
  onPreview,
  onFocus,
  marks,
  onMarks,
  onSaveVersion,
  onFind,
}: EditorHeaderProps) {
  const { id, type, status, publishedSlug, planned, inTrash, focused } = post;
  const { conflict, flush, flushThen } = saving;
  const router = useRouter();
  const [duplicating, duplicate] = useDuplicateContent(id);
  const [trashOpen, setTrashOpen] = useState(false);
  const discard = useDiscardChanges(id, saving.move, post.replaceDraft);
  const goesLiveAt = status === "scheduled" ? post.publishAt : null;

  const trash = (unsavedToo = false) =>
    start(async () => {
      const result = await saving.trash(unsavedToo);
      if (!result) {
        // Someone who throws a post away may not care about its last edits, but it's theirs to say.
        return void toast.error("Couldn't save your last changes, so it's not in the trash yet.", {
          action: { label: "Trash it anyway", onClick: () => trash(true) },
        });
      }
      if (result.error) return void toast.error(result.error);
      toast.success(publishedSlug ? "Moved to the trash and taken off the site." : "Moved to the trash.");
      router.push("/content");
    });

  return (
    <EditorBar focused={focused}>
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5 text-sm text-muted-foreground">
        <BarExtra from="md">
          <PostStatus status={status} goesLiveAt={post.scheduleNotice ? null : goesLiveAt} />
        </BarExtra>
        <BarExtra from="xl">
          {changes.unpublished && <UnpublishedChanges contentId={id} flush={async () => readOnly || flush()} />}
        </BarExtra>
        <BarExtra>
          <ProposedChanges
            proposals={post.proposals}
            saving={saving}
            replaceDraft={post.replaceDraft}
            goesLiveAt={goesLiveAt}
            disabled={pending || conflict}
            readOnly={readOnly}
          />
          <span className="tabular-nums">
            {CONTENT_TYPE_LABELS[type].name} · <ReadingTime />
          </span>
        </BarExtra>
        <BarStatus status={saving.status} conflict={conflict} focused={focused} lock={lock} refused={saving.refused} />
        <OthersHere focused={focused} />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <BarExtra>
          <ReviewMenu
            contentId={id}
            review={post.review}
            draft={draft}
            flushThen={flushThen}
            start={start}
            disabled={readOnly}
          />
        </BarExtra>
        <BarExtra from="xl">
          <CommentsButton open={openComments} onClick={onComments} />
          <PreviewMenu contentId={id} live={status === "published"} flush={flush} readOnly={readOnly} canShare={!inTrash} />
        </BarExtra>
        <Button
          variant={previewShows ? "secondary" : "ghost"}
          size="icon"
          className="hidden xl:inline-flex"
          aria-pressed={previewShows}
          aria-label="Preview next to the editor"
          title="Preview next to the editor"
          onClick={() => onPreview(!previewShows)}
        >
          <PanelRight />
        </Button>
        <PublishControls
          dialogs={publishDialogs}
          contentId={id}
          status={status}
          path={contentPath(type, draft.slug)}
          livePath={publishedSlug && contentPath(type, publishedSlug)}
          addressNote={movedSlugNote}
          liveUrl={post.liveUrl}
          publishAt={post.publishAt}
          planned={planned !== null}
          changes={planned ? changes.sincePlanned : changes.unpublished}
          move={saving.move}
          disabled={pending || conflict || readOnly}
        />
        <BarExtra from="md">
          <MoreMenu
            contentId={id}
            busy={pending}
            conflict={conflict}
            readOnly={readOnly}
            inTrash={inTrash}
            duplicating={duplicating}
            marks={marks}
            onMarks={onMarks}
            onSaveVersion={onSaveVersion}
            onFind={onFind}
            onDuplicate={() => duplicate(flushThen)}
            onDiscard={changes.unpublished ? () => discard.setOpen(true) : undefined}
            onTrash={() => setTrashOpen(true)}
          />
        </BarExtra>
        <FocusButton focused={focused} onChange={onFocus} />
        <DiscardDialog {...discard} planned={planned !== null} />
        <TrashDialog
          contentId={id}
          open={trashOpen && !inTrash}
          onOpenChange={setTrashOpen}
          live={publishedSlug !== null}
          planned={planned !== null}
          onConfirm={() => trash()}
        />
      </div>
    </EditorBar>
  );
}
