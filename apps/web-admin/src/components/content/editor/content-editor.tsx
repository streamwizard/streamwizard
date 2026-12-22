"use client";

import { useCallback, useEffect, useEffectEvent, useId, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  Check,
  Copy,
  History,
  ListCollapse,
  Loader2,
  MessageSquare,
  MoreHorizontal,
  PanelRight,
  Save,
  Search,
  Trash2,
  Undo2,
} from "lucide-react";
import { toast } from "sonner";
import { contentPath } from "@repo/cms";
import type { FocusPoint } from "@repo/cms/focus-point";
import {
  Badge,
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
  Label,
  Textarea,
} from "@repo/ui";
import { createTagAction } from "@/actions/cms/taxonomy";
import { LocalTime } from "@/components/shared/local-time";
import { SignInBanner } from "@/components/shared/sign-in-banner";
import type { AutosaveStatus } from "@/hooks/use-autosave";
import { useDiscardChanges } from "@/hooks/use-discard-changes";
import { useDiscarded } from "@/hooks/use-discarded";
import type { ReplaceDraft } from "@/hooks/use-draft-replacement";
import { useHeldDraft } from "@/hooks/use-held-draft";
import { useContentDraftRecovery } from "@/hooks/use-content-draft-recovery";
import { useDuplicateContent } from "@/hooks/use-duplicate-content";
import { useLeftOut } from "@/hooks/use-left-out";
import { useNewestState } from "@/hooks/use-newest-state";
import { usePostSaves } from "@/hooks/use-post-saves";
import { useSameValue } from "@/hooks/use-same-value";
import { useSlugUse } from "@/hooks/use-slug-use";
import {
  LIMITS,
  draftDetails,
  slugAfterTitle,
  type ContentDraft,
  type ContentType,
  type DraftDetails,
} from "@/lib/cms/draft";
import { CONTENT_TYPE_LABELS } from "@/lib/cms/content-types";
import type { CmsMediaItem } from "@/lib/cms/media/media-items";
import type { ScheduleNotice } from "@/lib/cms/publish/schedule-notice";
import { rememberPost } from "@/lib/cms/recent-posts";
import { slugNote } from "@repo/cms/publish/slug-use";
import type { LinkablePost } from "@/lib/cms/editor/linkable-posts";
import type { PostStats } from "@/lib/cms/post-stats";
import type { Review } from "@/lib/cms/review";
import type { CmsProposal } from "@/types/cms";
import { hasUnpublishedChanges } from "@/lib/cms/unpublished";
import { PageCrumb } from "@/lib/nav/crumbs";
import { optionNames, withNewTags } from "@/lib/cms/editor/option-names";
import { cn } from "@/lib/utils";
import type { TheirVersion } from "@/types/cms";
import { FormField, fieldState } from "../form-field";
import { Counter, TooLong } from "./counter";
import type { PickerOption } from "./chip-picker";
import { ConflictBanner } from "./conflict-banner";
import { DraftOverview, ReadingTime } from "./draft-overview";
import { FindReplaceDialog } from "@/components/content/editor/dialogs/find-replace-dialog";
import { PreviewMenu } from "@/components/content/editor/preview/preview-menu";
import { PreviewPane } from "@/components/content/editor/preview/preview-pane";
import { PageLinks } from "./page-links";
import { PostComments } from "./post-comments";
import { ProposedChanges } from "./proposals/proposed-changes";
import type { PublishDialogs } from "./publish-dialogs";
import { PublishControls } from "./publish-controls";
import { RestoreDraftDialog } from "@/components/content/editor/dialogs/restore-draft-dialog";
import { TrashDialog } from "@/components/content/editor/dialogs/trash-dialog";
import { DiscardDialog } from "../discard-dialog";
import { isReadableDraft } from "@/components/content/editor/blocks/readable";
import { ReviewMenu } from "./review-menu";
import { RichTextEditor, WorkspaceToolbar } from "./rich-text-editor";
import { ScheduleBanner } from "./schedule-banner";
import { SectionList } from "./section-list";
import { EditorSidebar } from "./sidebar/editor-sidebar";
import { BroughtBack } from "./brought-back";
import { UnpublishedChanges } from "./unpublished-changes";
import { useActionTransition } from "@/hooks/use-action-transition";
import { guardRequest } from "@/lib/actions/guard-request";

export type ContentStatus = "draft" | "scheduled" | "published" | "archived";

export interface EditorImage {
  url: string;
  alt: string;
  decorative: boolean;
  mimeType: string;
  focus: FocusPoint;
}

export interface ContentEditorProps {
  id: string;
  type: ContentType;
  status: ContentStatus;
  lockVersion: number;
  /** The version of the text in `initial`. */
  contentVersion: number;
  initial: ContentDraft;
  /** The live copy's slug, when the post is on the site. */
  publishedSlug: string | null;
  /** It has been on the site at some point, also when it isn't now. */
  wasPublic: boolean;
  /** The live page on the site, when published and the site URL is known. */
  liveUrl: string | null;
  /** When a scheduled post goes live. */
  publishAt: string | null;
  /** When the live copy was made. Null when the post isn't on the site. */
  publishedAt: string | null;
  /** A schedule that failed, or a post that is over its time. */
  scheduleNotice: ScheduleNotice | null;
  /** Whether readers can comment. Null when that couldn't be read. */
  readerCommentsOpen: boolean | null;
  scheduleCheckMs: number | null;
  /** The stored body was written by a newer deploy than this one. */
  futureBody: boolean;
  /** When the content last changed on the server. Null when nothing was saved since it was created. */
  draftSavedAt: string | null;
  /** Where this draft stands with the other admins. Advisory: it never blocks publishing. */
  review: Review;
  /** Changes an AI agent proposed that wait for an answer. */
  proposals: CmsProposal[];
  /** How it is read. Null when it was never counted. */
  stats: PostStats | null;
  /** The comment to open the page on, from a link. */
  linkedComment: string | null;
  options: { authors: PickerOption[]; categories: PickerOption[]; tags: PickerOption[]; related: PickerOption[] };
  /** Cover and OG images the draft already points at. */
  images: Record<string, EditorImage>;
  /** The public site, when known here: where a link that is only a path opens. */
  siteUrl: string | null;
  /** Other posts and guides, for the link search. */
  linkablePosts: LinkablePost[];
  /** The side-by-side preview, on wide screens. */
  beside: boolean;
  setBeside: (beside: boolean) => void;
  /** Puts other text in the draft on the server, and opens a new editor on it. */
  replaceDraft: ReplaceDraft;
  /** That is going on: the text here is about to go. */
  replacing: boolean;
}

const STATUS_LABELS: Record<ContentStatus, string> = {
  draft: "Draft",
  scheduled: "Scheduled",
  published: "Published",
  archived: "Archived",
};

const SAVE_STATUS: Record<Exclude<AutosaveStatus, "idle">, string> = {
  saving: "Saving…",
  saved: "Saved",
  error: "Couldn't save · kept on this device",
  retrying: "Couldn't save · kept on this device, trying again",
};

function SaveStatus({ status, conflict }: { status: AutosaveStatus; conflict: boolean }) {
  if (conflict) return null;
  if (status === "idle") return null;
  return (
    <span className="flex items-center gap-1.5 text-xs text-muted-foreground" role="status" aria-live="polite">
      {status === "saving" && <Loader2 className="size-3.5 animate-spin" aria-hidden />}
      {status === "saved" && <Check className="size-3.5" aria-hidden />}
      {(status === "error" || status === "retrying") && (
        <AlertTriangle className="size-3.5 text-destructive" aria-hidden />
      )}
      {SAVE_STATUS[status]}
    </span>
  );
}

/**
 * One blog post, guide or challenge. Everything autosaves into the working copy; the live
 * site only changes when it is published. A save that finds someone else's
 * newer version merges the two, or asks when both changed the same thing.
 */
export function ContentEditor(props: ContentEditorProps) {
  const { id, type, status, publishedSlug, publishedAt, futureBody, options, beside, setBeside } = props;
  const uid = useId();
  const router = useRouter();
  const [draft, setDraft, newestDraft] = useNewestState<ContentDraft>(props.initial);
  const [images, setImages] = useState(props.images);
  const [tagOptions, setTagOptions] = useState(options.tags);
  const [pending, start] = useActionTransition();
  const [duplicating, duplicate] = useDuplicateContent(id);
  const [trashOpen, setTrashOpen] = useState(false);
  const [findOpen, setFindOpen] = useState(false);
  const [folded, setFolded] = useState<string[]>([]);
  // Bumped by a restore: the editors own their content after mount, so the
  // only way to put different text in them is to mount them again.
  const [restoreKey, setRestoreKey] = useState(0);
  const [mounted, setMounted] = useState<ContentDraft>(props.initial);
  const [commentsOpen, setCommentsOpen] = useState(props.linkedComment !== null);
  const [openComments, setOpenComments] = useState<number | null>(null);
  const writing = useRef<HTMLDivElement>(null);
  const summaryField = useRef<HTMLTextAreaElement>(null);
  const publishDialogs = useRef<PublishDialogs>(null);
  const guide = type === "guide";
  const labels = CONTENT_TYPE_LABELS[type];
  // "Recent posts" in the command palette.
  useEffect(() => rememberPost(id), [id]);

  // This version can't show all of it, so nothing here may be saved over it.
  const unreadable = useMemo(() => !isReadableDraft(type, mounted), [type, mounted]);
  const readOnly = futureBody || unreadable;

  const restoreLocal = useCallback(
    (recovered: ContentDraft) => {
      setDraft(recovered);
      setMounted(recovered);
      setRestoreKey((key) => key + 1);
    },
    [setDraft],
  );
  const { copy, recovery } = useContentDraftRecovery(
    id,
    { type, draft: props.initial, savedAt: props.draftSavedAt, lockVersion: props.lockVersion },
    restoreLocal,
  );

  // These stay the same between renders, so a key press only renders the editor and the section it is in.
  const set = useCallback(
    <K extends keyof DraftDetails>(key: K, value: DraftDetails[K]) =>
      setDraft((current) => ({ ...current, [key]: value })),
    [setDraft],
  );
  const setBody = useCallback((body: ContentDraft["body"]) => setDraft((current) => ({ ...current, body })), [setDraft]);
  const changeSections = useCallback(
    (update: (sections: ContentDraft["sections"]) => ContentDraft["sections"]) =>
      setDraft((current) => ({ ...current, sections: update(current.sections) })),
    [setDraft],
  );

  const dropLeftOut = useLeftOut(setDraft, { ...options, tags: tagOptions });

  const showMerged = (merged: ContentDraft, theirs: TheirVersion) => {
    setDraft(merged);
    setMounted(merged);
    setImages((current) => ({ ...current, ...theirs.images }));
    setTagOptions((current) => withNewTags(current, theirs));
  };

  const saving = usePostSaves({
    id,
    type,
    ...useHeldDraft({ draft, newest: newestDraft, show: showMerged }, props.replacing),
    page: { lockVersion: props.lockVersion, contentVersion: props.contentVersion },
    copy,
    readOnly,
    onLeftOut: dropLeftOut,
  });
  const { conflict, flush, flushThen } = saving;
  const discard = useDiscardChanges(id, saving.move, props.replaceDraft);
  useDiscarded(id, saving.move, props.replaceDraft);
  const unpublishedChanges = [props.draftSavedAt, saving.savedAt].some((at) => hasUnpublishedChanges(at, publishedAt));

  const slugUse = useSlugUse(id, type, draft.slug);
  const details = useSameValue(draftDetails(draft));

  const setTitle = (title: string) =>
    setDraft((current) => ({ ...current, title, slug: slugAfterTitle(current, title, props.wasPublic) }));

  const saveVersion = () => {
    const version = saving.saveVersion();
    if (!version) return;
    start(async () => {
      if (await version) toast.success("Version saved. Find it under Revisions.");
    });
  };

  // Ctrl/Cmd+S saves a version instead of opening the browser's save dialog.
  // Ctrl/Cmd+H opens find and replace, like in most editors.
  const onShortcut = useEffectEvent((event: KeyboardEvent) => {
    if (!(event.metaKey || event.ctrlKey) || event.altKey) return;
    const key = event.key.toLowerCase();
    if (key === "s") {
      event.preventDefault();
      if (!props.replacing) saveVersion();
    } else if (key === "h") {
      event.preventDefault();
      if (!readOnly && !props.replacing) setFindOpen(true);
    }
  });
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => onShortcut(event);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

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

  const rememberImage = useCallback(
    (asset: CmsMediaItem) =>
      setImages((current) => ({
        ...current,
        [asset.id]: { url: asset.url, alt: asset.alt, decorative: asset.decorative, mimeType: asset.mimeType, focus: asset.focus },
      })),
    [],
  );

  const createTag = useCallback(async (name: string): Promise<PickerOption | null> => {
    const result = await guardRequest(() => createTagAction(name));
    if (!result) return null;
    if (result.error || !result.tag) {
      toast.error(result.error ?? "Couldn't add the tag.");
      return null;
    }
    const option = { id: result.tag.id, label: result.tag.name };
    setTagOptions((current) => [...current, option].sort((a, b) => a.label.localeCompare(b.label)));
    return option;
  }, []);

  const plainFields = useSameValue([
    { label: "Title", value: draft.title },
    { label: "Summary", value: draft.summary },
    { label: "Excerpt", value: draft.excerpt },
    { label: "SEO title", value: draft.seoTitle },
    { label: "Meta description", value: draft.seoDescription },
    ...(guide
      ? [
          ...draft.sections.map((section, index) => ({ label: `Section ${index + 1} title`, value: section.title })),
          ...draft.prerequisites.map((item, index) => ({ label: `Prerequisite ${index + 1}`, value: item })),
        ]
      : []),
  ]);
  const replaceInFields = useCallback(
    (replace: (text: string) => string) =>
      setDraft((current) => ({
        ...current,
        title: replace(current.title),
        summary: replace(current.summary),
        excerpt: replace(current.excerpt),
        seoTitle: replace(current.seoTitle),
        seoDescription: replace(current.seoDescription),
        sections: current.sections.map((section) => ({ ...section, title: replace(section.title) })),
        prerequisites: current.prerequisites.map(replace),
      })),
    [setDraft],
  );
  const openFind = useCallback(() => setFindOpen(true), []);

  return (
    <DraftOverview
      type={type}
      draft={draft}
      images={images}
      slugUse={slugUse}
      linkablePosts={props.linkablePosts}
      siteUrl={props.siteUrl}
    >
      {!readOnly && <PageLinks sections={draft.sections} setDraft={setDraft} />}
      <BroughtBack
        contentId={id}
        type={type}
        draft={draft}
        setDraft={setDraft}
        copy={copy}
        flushThen={flushThen}
        waiting={recovery.open}
        readOnly={readOnly}
        addImages={(more) => setImages((current) => ({ ...current, ...more }))}
      />
      <div className="flex flex-col gap-6">
        {/* Read-only, a restored copy couldn't be saved. It stays in this browser until it can. */}
        <RestoreDraftDialog {...recovery} open={recovery.open && !readOnly} />
        <PostComments
          contentId={id}
          open={commentsOpen}
          onOpenChange={setCommentsOpen}
          onCountChange={setOpenComments}
          linkedId={props.linkedComment}
        />
        <PageCrumb label={draft.title.trim() || "Untitled"} href={`/content/${id}`} />
        <h1 className="sr-only">{draft.title.trim() || labels.untitled}</h1>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5 text-sm text-muted-foreground">
            <Badge variant={status === "published" ? "default" : "outline"}>{STATUS_LABELS[status]}</Badge>
            {status === "scheduled" && props.publishAt && props.scheduleNotice === null && (
              <span className="text-xs">
                Goes live <LocalTime iso={props.publishAt} format="weekday" />
              </span>
            )}
            {unpublishedChanges && <UnpublishedChanges contentId={id} flush={flush} />}
            <ProposedChanges
              proposals={props.proposals}
              saving={saving}
              replaceDraft={props.replaceDraft}
              goesLiveAt={status === "scheduled" ? props.publishAt : null}
              disabled={pending || conflict || readOnly}
            />
            <span className="tabular-nums">
              {labels.name} · <ReadingTime />
            </span>
            <SaveStatus status={saving.status} conflict={conflict} />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <ReviewMenu contentId={id} review={props.review} draft={draft} flushThen={flushThen} start={start} />
            <Button variant="ghost" className="h-11 md:h-9" onClick={() => setCommentsOpen(true)}>
              <MessageSquare aria-hidden />
              Comments
              {openComments !== null && openComments > 0 && <Badge variant="secondary">{openComments}</Badge>}
            </Button>
            <PreviewMenu contentId={id} live={status === "published"} flush={flush} />
            <Button
              variant={beside ? "secondary" : "ghost"}
              size="icon"
              className="hidden xl:inline-flex"
              aria-pressed={beside}
              aria-label="Preview next to the editor"
              title="Preview next to the editor"
              onClick={() => setBeside(!beside)}
            >
              <PanelRight />
            </Button>
            <PublishControls
              dialogs={publishDialogs}
              contentId={id}
              status={status}
              path={contentPath(type, draft.slug)}
              livePath={publishedSlug && contentPath(type, publishedSlug)}
              addressNote={slugUse?.kind === "moved" ? slugNote(slugUse) : null}
              liveUrl={props.liveUrl}
              publishAt={props.publishAt}
              move={saving.move}
              disabled={pending || conflict || readOnly}
            />
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="icon" className="size-11 md:size-9" aria-label="More actions">
                  <MoreHorizontal />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-52 max-md:[&>[role=menuitem]]:min-h-11">
                <DropdownMenuItem onSelect={saveVersion} disabled={pending || conflict || readOnly}>
                  <Save aria-hidden />
                  Save version
                  <DropdownMenuShortcut>Ctrl S</DropdownMenuShortcut>
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => setFindOpen(true)} disabled={readOnly}>
                  <Search aria-hidden />
                  Find and replace
                  <DropdownMenuShortcut>Ctrl H</DropdownMenuShortcut>
                </DropdownMenuItem>
                <DropdownMenuItem asChild>
                  <Link href={`/content/${id}/revisions`}>
                    <History aria-hidden />
                    Revisions
                  </Link>
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => duplicate(flushThen)} disabled={pending || duplicating}>
                  <Copy aria-hidden />
                  Duplicate
                </DropdownMenuItem>
                {unpublishedChanges && (
                  <DropdownMenuItem onSelect={() => discard.setOpen(true)} disabled={pending || conflict || readOnly}>
                    <Undo2 aria-hidden />
                    Discard changes…
                  </DropdownMenuItem>
                )}
                <DropdownMenuSeparator />
                <DropdownMenuItem variant="destructive" onSelect={() => setTrashOpen(true)} disabled={pending}>
                  <Trash2 aria-hidden />
                  Move to trash
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
            <DiscardDialog {...discard} />
            <TrashDialog
              contentId={id}
              open={trashOpen}
              onOpenChange={setTrashOpen}
              live={publishedSlug !== null}
              onConfirm={() => trash()}
            />
          </div>
        </div>

        {saving.question && (
          <ConflictBanner
            type={type}
            conflict={saving.question}
            draft={draft}
            names={optionNames({ ...options, tags: tagOptions })}
            images={images}
            onChoose={saving.choose}
            busy={saving.choosing}
          />
        )}
        {saving.refused && (
          <SignInBanner
            problem={saving.refused.problem}
            safe={saving.refused.kept ? "Your text is safe on this device." : undefined}
          />
        )}
        <ScheduleBanner
          contentId={id}
          notice={props.scheduleNotice}
          checkMs={props.scheduleCheckMs}
          onSchedule={() => publishDialogs.current?.schedule()}
          onPublish={() => publishDialogs.current?.publish()}
          disabled={pending || conflict || readOnly}
        />

        {readOnly && (
          <div role="alert" className="rounded-lg border border-destructive/50 bg-destructive/5 p-3 text-sm">
            This post was made with a newer version of the editor, so it&apos;s read-only here and parts of it may be
            missing. Reload the page to edit it.
          </div>
        )}

        <fieldset
          disabled={readOnly}
          className={cn(
            "grid min-w-0 gap-6",
            beside ? "xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]" : "xl:grid-cols-[minmax(0,1fr)_22rem]",
          )}
        >
          <div ref={writing} className="min-w-0 space-y-6">
            <Textarea
              value={draft.title}
              {...fieldState(`${uid}-title`, draft.title.length > LIMITS.title)}
              rows={1}
              // A title is one line on the site: Enter moves on to the summary.
              onChange={(event) => setTitle(event.target.value.replace(/\s*\n\s*/g, " "))}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  summaryField.current?.focus();
                }
              }}
              placeholder={guide ? "How to …" : type === "challenge" ? "Minecraft, but …" : "Title"}
              aria-label="Title"
              className="min-h-0 resize-none rounded-none border-0 border-b border-transparent bg-transparent px-0 py-1 text-2xl leading-tight font-semibold tracking-tight shadow-none focus-visible:border-ring focus-visible:ring-0 md:text-3xl dark:bg-transparent"
            />
            <TooLong id={`${uid}-title`} value={draft.title} max={LIMITS.title} />
            <FormField
              label="Summary"
              htmlFor={`${uid}-summary`}
              hint={
                <>
                  The short, direct answer at the top of the page. AI assistants and search snippets quote it.{" "}
                  <Counter value={draft.summary} max={LIMITS.summary} />
                </>
              }
            >
              <Textarea
                ref={summaryField}
                id={`${uid}-summary`}
                value={draft.summary}
                {...fieldState(`${uid}-summary`, draft.summary.length > LIMITS.summary)}
                rows={2}
                onChange={(event) => set("summary", event.target.value)}
              />
            </FormField>

            <WorkspaceToolbar onFind={openFind} />

            <div className="space-y-1.5">
              <Label>{guide ? "Intro" : "Body"}</Label>
              <RichTextEditor
                key={restoreKey}
                initial={mounted.body}
                onChange={setBody}
                placeholder={guide ? "What will the reader have built by the end?" : "Start writing…"}
                label={guide ? "Intro" : "Body"}
                contentType={type}
                readOnly={readOnly}
              />
            </div>

            {guide && (
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-3">
                  <h2 className="text-base font-semibold">Sections</h2>
                  {draft.sections.length > 1 && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="h-11 md:h-8"
                      onClick={() => setFolded(folded.length > 0 ? [] : draft.sections.map((section) => section.id))}
                    >
                      <ListCollapse aria-hidden />
                      {folded.length > 0 ? "Unfold all" : "Fold all"}
                    </Button>
                  )}
                </div>
                <SectionList
                  key={restoreKey}
                  sections={draft.sections}
                  onChange={changeSections}
                  folded={folded}
                  onFold={setFolded}
                  readOnly={readOnly}
                />
              </div>
            )}
          </div>

          {beside && (
            <aside className="hidden min-w-0 xl:sticky xl:top-[4.5rem] xl:block xl:h-[calc(100dvh-5.5rem)] xl:self-start xl:pb-4">
              <PreviewPane
                contentId={id}
                flush={flush}
                version={saving.version}
                saving={saving.status}
                live={props.status === "published" && unpublishedChanges}
                onClose={() => setBeside(false)}
              />
            </aside>
          )}
          <EditorSidebar
            id={id}
            type={type}
            draft={details}
            set={set}
            publishedSlug={publishedSlug}
            wasPublic={props.wasPublic}
            stats={props.stats}
            readerCommentsOpen={props.readerCommentsOpen}
            slugUse={slugUse}
            options={options}
            tagOptions={tagOptions}
            onCreateTag={createTag}
            cover={draft.coverAssetId ? (images[draft.coverAssetId] ?? null) : null}
            og={draft.ogAssetId ? (images[draft.ogAssetId] ?? null) : null}
            onImage={rememberImage}
            writing={writing}
            onFold={setFolded}
            hidden={beside}
          />
        </fieldset>

        <FindReplaceDialog
          open={findOpen}
          onOpenChange={setFindOpen}
          fields={plainFields}
          onReplaceFields={replaceInFields}
        />
      </div>
    </DraftOverview>
  );
}
