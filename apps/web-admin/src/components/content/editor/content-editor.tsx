"use client";

import { useCallback, useEffect, useEffectEvent, useId, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  Check,
  ChevronRight,
  CircleAlert,
  Copy,
  History,
  ImagePlus,
  ListCollapse,
  Loader2,
  MessageSquare,
  MoreHorizontal,
  PanelRight,
  Plus,
  Save,
  Search,
  Trash2,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { contentPath, countWords } from "@repo/cms";
import {
  Badge,
  Button,
  Card,
  CardContent,
  Checkbox,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
  Input,
  Label,
  NativeSelect,
  NativeSelectOption,
  Switch,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  Textarea,
} from "@repo/ui";
import { saveContentDraftAction, trashContentAction } from "@/actions/cms/content";
import { createTagAction } from "@/actions/cms/taxonomy";
import { LocalTime } from "@/components/shared/local-time";
import { SignInBanner } from "@/components/shared/sign-in-banner";
import { useAutosave, type AutosaveStatus } from "@/hooks/use-autosave";
import { useContentDraftRecovery } from "@/hooks/use-content-draft-recovery";
import { useDuplicateContent } from "@/hooks/use-duplicate-content";
import { useLeftOut } from "@/hooks/use-left-out";
import { useSignInProblem } from "@/hooks/use-sign-in-problem";
import { useSignInRetry } from "@/hooks/use-sign-in-retry";
import { useSlugUse } from "@/hooks/use-slug-use";
import {
  DIFFICULTIES,
  LIMITS,
  canonicalProblem,
  deriveDraft,
  slugAfterTitle,
  wholeNumber,
  type ContentDraft,
  type ContentType,
  type Difficulty,
  type DraftSaveKind,
} from "@/lib/cms/draft";
import { CONTENT_TYPE_LABELS } from "@/lib/cms/content-types";
import type { CmsMediaItem } from "@/lib/cms/media/media-items";
import { moveWithLock } from "@/lib/cms/editor/move";
import type { ScheduleNotice } from "@/lib/cms/publish/schedule-notice";
import { publishReadiness } from "@/lib/cms/publish/readiness";
import { rememberPost } from "@/lib/cms/recent-posts";
import { slugNote } from "@/lib/cms/publish/slug-use";
import type { LinkablePost } from "@/lib/cms/editor/linkable-posts";
import type { PostStats } from "@/lib/cms/post-stats";
import type { Review } from "@/lib/cms/review";
import { hasUnpublishedChanges } from "@/lib/cms/unpublished";
import { PageCrumb } from "@/lib/nav/crumbs";
import type { LinkTarget } from "@/lib/cms/editor/links";
import { cn } from "@/lib/utils";
import { FormField, fieldState } from "../form-field";
import { Counter, TooLong } from "./counter";
import { ImagePickerDialog } from "../image-picker-dialog";
import { ChipPicker, type PickerOption } from "./chip-picker";
import { SlugField } from "./slug-field";
import { CommentsSheet } from "@/components/content/editor/dialogs/comments-sheet";
import { EditorOutline } from "./editor-outline";
import { EditorWorkspace } from "./editor-workspace";
import { FindReplaceDialog } from "@/components/content/editor/dialogs/find-replace-dialog";
import { PreviewMenu } from "@/components/content/editor/preview/preview-menu";
import { PreviewPane } from "@/components/content/editor/preview/preview-pane";
import { PageLinks } from "./page-links";
import { PerformanceTab } from "./performance-tab";
import type { PublishDialogs } from "./publish-dialogs";
import { PublishControls } from "./publish-controls";
import { useLinkCheck } from "@/hooks/use-link-check";
import { ReadinessList } from "./readiness-list";
import { RestoreDraftDialog } from "@/components/content/editor/dialogs/restore-draft-dialog";
import { TrashDialog } from "@/components/content/editor/dialogs/trash-dialog";
import { LinkedFromList } from "./linked-from";
import { isReadableDraft } from "@/components/content/editor/blocks/readable";
import { ReviewMenu } from "./review-menu";
import { RichTextEditor, WorkspaceToolbar } from "./rich-text-editor";
import { ScheduleBanner } from "./schedule-banner";
import { SearchPreview } from "@repo/ui/components/search-preview";
import { SectionList } from "./section-list";
import { useActionTransition } from "@/hooks/use-action-transition";
import { useMovedPostLock } from "@/hooks/use-moved-post-lock";
import { guardRequest } from "@/lib/actions/guard-request";

export type ContentStatus = "draft" | "scheduled" | "published" | "archived";

export interface EditorImage {
  url: string;
  alt: string;
  decorative: boolean;
  mimeType: string;
}

export interface ContentEditorProps {
  id: string;
  type: ContentType;
  status: ContentStatus;
  lockVersion: number;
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
  scheduleCheckMs: number | null;
  /** The stored body was written by a newer deploy than this one. */
  futureBody: boolean;
  /** When the content last changed on the server. Null when nothing was saved since it was created. */
  draftSavedAt: string | null;
  /** Where this draft stands with the other admins. Advisory: it never blocks publishing. */
  review: Review;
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
}

const STATUS_LABELS: Record<ContentStatus, string> = {
  draft: "Draft",
  scheduled: "Scheduled",
  published: "Published",
  archived: "Archived",
};

function SaveStatus({ status, conflict }: { status: AutosaveStatus; conflict: boolean }) {
  if (conflict) return null;
  if (status === "idle") return null;
  return (
    <span className="flex items-center gap-1.5 text-xs text-muted-foreground" role="status" aria-live="polite">
      {status === "saving" && <Loader2 className="size-3.5 animate-spin" aria-hidden />}
      {status === "saved" && <Check className="size-3.5" aria-hidden />}
      {status === "error" && <AlertTriangle className="size-3.5 text-destructive" aria-hidden />}
      {status === "saving" ? "Saving…" : status === "saved" ? "Saved" : "Couldn't save · kept on this device"}
    </span>
  );
}

function ImageField({
  label,
  hint,
  image,
  onPick,
  onClear,
}: {
  label: string;
  hint: string;
  image: EditorImage | null;
  onPick: () => void;
  onClear: () => void;
}) {
  return (
    <div className="space-y-2">
      <p className="text-sm font-medium">{label}</p>
      {image ? (
        // eslint-disable-next-line @next/next/no-img-element -- CDN image in an internal tool
        <img src={image.url} alt={image.alt} className="aspect-video w-full rounded-md border bg-muted object-cover" />
      ) : (
        <div className="flex aspect-video w-full items-center justify-center rounded-md border border-dashed text-muted-foreground">
          <ImagePlus aria-hidden className="size-6" />
        </div>
      )}
      <div className="flex gap-2">
        <Button type="button" variant="outline" size="sm" className="h-11 md:h-8" onClick={onPick}>
          {image ? "Change" : "Choose"}
        </Button>
        {image && (
          <Button type="button" variant="ghost" size="sm" className="h-11 md:h-8" onClick={onClear}>
            <X aria-hidden />
            Remove
          </Button>
        )}
      </div>
      <p className="text-xs text-muted-foreground">{hint}</p>
    </div>
  );
}

/**
 * One blog post, guide or challenge. Everything autosaves into the working copy; the live
 * site only changes when it is published. A save that finds someone else's
 * newer version stops autosaving and asks for a reload instead of overwriting.
 */
export function ContentEditor(props: ContentEditorProps) {
  const { id, type, status, publishedSlug, publishedAt, futureBody, options } = props;
  const uid = useId();
  const router = useRouter();
  const [draft, setDraft] = useState<ContentDraft>(props.initial);
  const [images, setImages] = useState(props.images);
  const [conflict, setConflict] = useState(false);
  const [picker, setPicker] = useState<"cover" | "og" | null>(null);
  const [tagOptions, setTagOptions] = useState(options.tags);
  const [pending, start] = useActionTransition();
  const [duplicating, duplicate] = useDuplicateContent(id);
  const [trashOpen, setTrashOpen] = useState(false);
  const [findOpen, setFindOpen] = useState(false);
  const [folded, setFolded] = useState<string[]>([]);
  // The side-by-side preview, on wide screens. `saves` ticks after every save so it reloads.
  const [beside, setBeside] = useState(false);
  const [saves, setSaves] = useState(0);
  // When the last save here changed the content. The page's own time is from when it was rendered.
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const unpublishedChanges = [props.draftSavedAt, savedAt].some((at) => hasUnpublishedChanges(at, publishedAt));
  // Bumped by a restore: the editors own their content after mount, so the
  // only way to put different text in them is to mount them again.
  const [restoreKey, setRestoreKey] = useState(0);
  const [mounted, setMounted] = useState<ContentDraft>(props.initial);
  const [commentsOpen, setCommentsOpen] = useState(props.linkedComment !== null);
  const [openComments, setOpenComments] = useState<number | null>(null);
  const lock = useRef(props.lockVersion);
  useMovedPostLock(props, (follow) => {
    lock.current = follow(lock.current);
  });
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

  const restoreLocal = useCallback((recovered: ContentDraft) => {
    setDraft(recovered);
    setMounted(recovered);
    setRestoreKey((key) => key + 1);
  }, []);
  const { copy, recovery } = useContentDraftRecovery(
    id,
    { type, draft: props.initial, savedAt: props.draftSavedAt, lockVersion: props.lockVersion },
    restoreLocal,
  );

  const set = <K extends keyof ContentDraft>(key: K, value: ContentDraft[K]) =>
    setDraft((current) => ({ ...current, [key]: value }));

  const dropLeftOut = useLeftOut(setDraft, { ...options, tags: tagOptions });

  const signIn = useSignInProblem();

  const save = async (value: ContentDraft, kind: DraftSaveKind = "autosave"): Promise<boolean> => {
    if (readOnly) return false;
    // Parked here first: if the request never lands, or a conflict means there
    // won't be one, the text survives the tab.
    const kept = hasUnsaved() && copy.keep(value, lock.current);
    if (conflict) return false;
    // A version asked for right after a restore is a second save: the first keeps what the restore replaces.
    if (kind === "manual" && copy.isRestored() && !(await save(value, "restore"))) return false;
    const result = await signIn.watch(kept, () =>
      saveContentDraftAction(id, type, lock.current, value, copy.isRestored() ? "restore" : kind),
    );
    if (!result) return false;
    if (result.conflict) {
      setConflict(true);
      return false;
    }
    if (result.error || result.lockVersion === null) {
      toast.error(result.error ?? "Couldn't save.");
      return false;
    }
    lock.current = result.lockVersion;
    copy.landed(result.savedAt);
    setSaves((count) => count + 1);
    setSavedAt(result.savedAt);
    if (result.leftOut) dropLeftOut(value, result.leftOut);
    if (result.removed > 0) toast.warning("Some pasted content isn't supported here and was left out when saving.");
    return true;
  };

  const {
    status: saveStatus,
    flush,
    flushThen,
    saveNow,
    hasUnsaved,
  } = useAutosave(draft, (value) => save(value));

  // A tab closed inside the debounce, or while a save is failing, still leaves
  // the text in this browser. pagehide fires where beforeunload doesn't (iOS,
  // bfcache), and localStorage is synchronous, so it always completes.
  const park = useEffectEvent(() => copy.leave(draft, lock.current, hasUnsaved()));
  useEffect(() => {
    const onLeave = () => park();
    window.addEventListener("pagehide", onLeave);
    return () => window.removeEventListener("pagehide", onLeave);
  }, []);

  // Back online, or back from signing in on another tab: send what's waiting
  // instead of sitting on "Couldn't save" until the next keystroke.
  useEffect(() => {
    const retry = () => {
      if (hasUnsaved()) void flush();
    };
    window.addEventListener("online", retry);
    window.addEventListener("focus", retry);
    return () => {
      window.removeEventListener("online", retry);
      window.removeEventListener("focus", retry);
    };
  }, [flush, hasUnsaved]);

  // With nothing left to save there is nothing to wait for either.
  useSignInRetry(signIn.refused !== null, () => (hasUnsaved() ? void flush() : signIn.forget()));

  const derived = useMemo(() => deriveDraft(type, draft), [type, draft]);
  const cover = draft.coverAssetId ? (images[draft.coverAssetId] ?? null) : null;
  const og = draft.ogAssetId ? (images[draft.ogAssetId] ?? null) : null;
  const slugUse = useSlugUse(id, type, draft.slug);
  const links = useLinkCheck(type, draft);
  const readiness = useMemo(
    () =>
      publishReadiness(type, draft, {
        coverAlt: cover ? { alt: cover.alt, decorative: cover.decorative } : undefined,
        slugUse,
        socialImageType: og?.mimeType,
        links,
      }),
    [type, draft, cover, og, slugUse, links],
  );
  const errors = readiness.filter((item) => item.severity === "error");
  const warnings = readiness.filter((item) => item.severity === "warning");
  const linkTargets = useMemo<LinkTarget[]>(
    () => [
      ...derived.toc
        .filter((entry) => entry.text)
        .map((entry) => ({ label: entry.text, href: `#${entry.anchor}`, hint: "On this page" })),
      ...props.linkablePosts.map((post) => ({
        label: post.title,
        href: post.path,
        hint: `${CONTENT_TYPE_LABELS[post.type].name}${post.live ? "" : " · not live"}`,
        live: post.live,
      })),
    ],
    [derived.toc, props.linkablePosts],
  );

  // A post with some structure opens on its outline; a fresh one on its details.
  const [tab, setTab] = useState(() => (derived.toc.length > 1 ? "outline" : "details"));

  const setTitle = (title: string) =>
    setDraft((current) => ({ ...current, title, slug: slugAfterTitle(current, title, props.wasPublic) }));

  const saveVersion = () => {
    // An autosave that fails says so in the status line. Asking for a version deserves an answer.
    const saving = saveNow(async (value) => (await guardRequest(() => save(value, "manual"))) ?? false);
    if (!saving) return;
    start(async () => {
      if (await saving) toast.success("Version saved. Find it under Revisions.");
    });
  };

  // Ctrl/Cmd+S saves a version instead of opening the browser's save dialog.
  // Ctrl/Cmd+H opens find and replace, like in most editors.
  const onShortcut = useEffectEvent((event: KeyboardEvent) => {
    if (!(event.metaKey || event.ctrlKey) || event.altKey) return;
    const key = event.key.toLowerCase();
    if (key === "s") {
      event.preventDefault();
      saveVersion();
    } else if (key === "h") {
      event.preventDefault();
      if (!readOnly) setFindOpen(true);
    }
  });
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => onShortcut(event);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const trash = (unsavedToo = false) =>
    start(async () => {
      const move = () => trashContentAction(id, lock.current);
      const result = unsavedToo ? await move() : await flushThen(move);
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

  const rememberImage = (asset: CmsMediaItem) =>
    setImages((current) => ({
      ...current,
      [asset.id]: { url: asset.url, alt: asset.alt, decorative: asset.decorative, mimeType: asset.mimeType },
    }));

  const pickImage = (asset: CmsMediaItem) => {
    rememberImage(asset);
    if (picker === "cover") set("coverAssetId", asset.id);
    if (picker === "og") set("ogAssetId", asset.id);
  };

  const createTag = async (name: string): Promise<PickerOption | null> => {
    const result = await guardRequest(() => createTagAction(name));
    if (!result) return null;
    if (result.error || !result.tag) {
      toast.error(result.error ?? "Couldn't add the tag.");
      return null;
    }
    const option = { id: result.tag.id, label: result.tag.name };
    setTagOptions((current) => [...current, option].sort((a, b) => a.label.localeCompare(b.label)));
    return option;
  };

  const categoryOptions = options.categories.filter((option) => draft.categoryIds.includes(option.id));

  const plainFields = [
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
  ];
  const replaceInFields = (replace: (text: string) => string) =>
    setDraft((current) => ({
      ...current,
      title: replace(current.title),
      summary: replace(current.summary),
      excerpt: replace(current.excerpt),
      seoTitle: replace(current.seoTitle),
      seoDescription: replace(current.seoDescription),
      sections: current.sections.map((section) => ({ ...section, title: replace(section.title) })),
      prerequisites: current.prerequisites.map(replace),
    }));

  return (
    <EditorWorkspace linkTargets={linkTargets} siteUrl={props.siteUrl}>
      {!readOnly && <PageLinks sections={draft.sections} setDraft={setDraft} />}
      <div className="flex flex-col gap-6">
        {/* Read-only, a restored copy couldn't be saved. It stays in this browser until it can. */}
        <RestoreDraftDialog {...recovery} open={recovery.open && !readOnly} />
        <CommentsSheet
          contentId={id}
          open={commentsOpen}
          onOpenChange={setCommentsOpen}
          headings={derived.toc.map((entry) => ({ anchor: entry.anchor, text: entry.text || "Untitled heading" }))}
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
            {unpublishedChanges && <Badge variant="secondary">Unpublished changes</Badge>}
            <span className="tabular-nums">
              {labels.name} · {derived.words} words · {derived.minutes} min read
            </span>
            <SaveStatus status={saveStatus} conflict={conflict} />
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
              onClick={() => setBeside((open) => !open)}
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
              readiness={readiness}
              publishAt={props.publishAt}
              move={(action) => flushThen(() => moveWithLock(lock, action))}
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
                <DropdownMenuSeparator />
                <DropdownMenuItem variant="destructive" onSelect={() => setTrashOpen(true)} disabled={pending}>
                  <Trash2 aria-hidden />
                  Move to trash
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
            <TrashDialog
              contentId={id}
              open={trashOpen}
              onOpenChange={setTrashOpen}
              live={publishedSlug !== null}
              onConfirm={() => trash()}
            />
          </div>
        </div>

        {conflict && (
          <div
            role="alert"
            className="flex flex-wrap items-center gap-3 rounded-lg border border-destructive/50 bg-destructive/5 p-3 text-sm"
          >
            <CircleAlert className="size-4 text-destructive" aria-hidden />
            <span className="flex-1">
              Someone else saved this post in another tab or session. Autosave is paused so nothing gets overwritten.
              What you type stays in this browser, and you can bring it back after the reload.
            </span>
            <Button size="sm" className="h-11 md:h-8" onClick={() => window.location.reload()}>
              Reload their version
            </Button>
          </div>
        )}
        {signIn.refused && (
          <SignInBanner
            problem={signIn.refused.problem}
            safe={signIn.refused.kept ? "Your text is safe on this device." : undefined}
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

            <WorkspaceToolbar onFind={() => setFindOpen(true)} />

            <div className="space-y-1.5">
              <Label>{guide ? "Intro" : "Body"}</Label>
              <RichTextEditor
                key={restoreKey}
                initial={mounted.body}
                onChange={(body) => set("body", body)}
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
                  onChange={(update) => setDraft((current) => ({ ...current, sections: update(current.sections) }))}
                  anchors={derived.toc.map((entry) => entry.anchor)}
                  words={(derived.sections ?? []).map((section) => countWords(section.body_text))}
                  folded={folded}
                  onFold={setFolded}
                  readOnly={readOnly}
                />
              </div>
            )}
          </div>

          {beside && (
            <aside className="hidden min-w-0 xl:sticky xl:top-[4.5rem] xl:block xl:h-[calc(100dvh-5.5rem)] xl:self-start xl:pb-4">
              <PreviewPane contentId={id} flush={flush} reloadKey={saves} onClose={() => setBeside(false)} />
            </aside>
          )}
          <aside
            className={cn(
              "min-w-0 space-y-3 xl:sticky xl:top-[4.5rem] xl:max-h-[calc(100dvh-5.5rem)] xl:self-start xl:overflow-y-auto xl:overscroll-contain xl:pb-4",
              beside && "xl:hidden",
            )}
          >
            <button
              type="button"
              onClick={() => setTab("checks")}
              className="flex w-full items-center gap-2 rounded-lg border px-3 py-2.5 text-left text-sm transition-colors hover:bg-muted/60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
            >
              {errors.length > 0 ? (
                <CircleAlert className="size-4 shrink-0 text-destructive" aria-hidden />
              ) : (
                <Check className="size-4 shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden />
              )}
              <span className="flex-1">
                {errors.length > 0
                  ? `${errors.length} ${errors.length === 1 ? "thing" : "things"} to fix before it can go live`
                  : "Ready to publish"}
                {warnings.length > 0 && (
                  <span className="text-muted-foreground"> · {warnings.length} worth a look</span>
                )}
              </span>
              <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden />
            </button>
            <Tabs value={tab} onValueChange={setTab}>
              {/* With Performance the tabs no longer fit on one line. */}
              <TabsList className={cn("w-full", props.wasPublic && "h-auto! flex-wrap [&>button]:h-8")}>
                <TabsTrigger value="outline">Outline</TabsTrigger>
                <TabsTrigger value="details">Details</TabsTrigger>
                <TabsTrigger value="seo">SEO</TabsTrigger>
                {guide && <TabsTrigger value="guide">Guide</TabsTrigger>}
                <TabsTrigger value="checks">
                  Checks
                  {errors.length > 0 && (
                    <Badge variant="destructive" className="ml-1 px-1.5 text-[10px] tabular-nums">
                      {errors.length}
                    </Badge>
                  )}
                </TabsTrigger>
                {props.wasPublic && <TabsTrigger value="performance">Performance</TabsTrigger>}
              </TabsList>

              <TabsContent value="outline">
                <Card>
                  <CardContent>
                    <EditorOutline
                      entries={derived.toc}
                      root={writing}
                      onUnfold={(sectionId) => setFolded((current) => current.filter((id) => id !== sectionId))}
                    />
                  </CardContent>
                </Card>
              </TabsContent>

              <TabsContent value="details">
                <Card>
                  <CardContent className="space-y-5">
                    <SlugField
                      id={`${uid}-slug`}
                      type={type}
                      value={draft.slug}
                      title={draft.title}
                      publishedSlug={publishedSlug}
                      use={slugUse}
                      onChange={(slug) => set("slug", slug)}
                    />
                    <FormField
                      label="Excerpt"
                      htmlFor={`${uid}-excerpt`}
                      hint={
                        <>
                          One or two sentences for cards and link previews.{" "}
                          <Counter value={draft.excerpt} max={LIMITS.excerpt} />
                        </>
                      }
                    >
                      <Textarea
                        id={`${uid}-excerpt`}
                        value={draft.excerpt}
                        {...fieldState(`${uid}-excerpt`, draft.excerpt.length > LIMITS.excerpt)}
                        rows={3}
                        onChange={(event) => set("excerpt", event.target.value)}
                      />
                    </FormField>
                    <ImageField
                      label="Cover image"
                      hint="Shown on cards and at the top of the page. 1600 × 900 works well."
                      image={cover}
                      onPick={() => setPicker("cover")}
                      onClear={() => set("coverAssetId", null)}
                    />
                    <div className="space-y-1.5">
                      <Label>Authors</Label>
                      <ChipPicker
                        label="Authors"
                        options={options.authors}
                        value={draft.authorIds}
                        onChange={(ids) => set("authorIds", ids)}
                        max={10}
                      />
                      <p className="text-xs text-muted-foreground">The first one is the byline.</p>
                    </div>
                    <div className="space-y-1.5">
                      <Label>Categories</Label>
                      <ChipPicker
                        label="Categories"
                        options={options.categories}
                        value={draft.categoryIds}
                        onChange={(ids) => set("categoryIds", ids)}
                        max={10}
                      />
                    </div>
                    {categoryOptions.length > 1 && (
                      <FormField
                        label="Primary category"
                        htmlFor={`${uid}-primary`}
                        hint="Used in the breadcrumb and for related posts."
                      >
                        <NativeSelect
                          id={`${uid}-primary`}
                          value={draft.primaryCategoryId ?? ""}
                          onChange={(event) => set("primaryCategoryId", event.target.value || null)}
                          className="w-full"
                        >
                          <NativeSelectOption value="">First one</NativeSelectOption>
                          {categoryOptions.map((option) => (
                            <NativeSelectOption key={option.id} value={option.id}>
                              {option.label}
                            </NativeSelectOption>
                          ))}
                        </NativeSelect>
                      </FormField>
                    )}
                    <div className="space-y-1.5">
                      <Label>Tags</Label>
                      <ChipPicker
                        label="Tags"
                        options={tagOptions}
                        value={draft.tagIds}
                        onChange={(ids) => set("tagIds", ids)}
                        max={30}
                        onCreate={createTag}
                      />
                    </div>
                    <div className="space-y-1.5">
                      <Label>Related posts</Label>
                      <ChipPicker
                        label="Related"
                        options={options.related.filter((option) => option.id !== id)}
                        value={draft.relatedIds}
                        onChange={(ids) => set("relatedIds", ids)}
                        max={10}
                      />
                      <p className="text-xs text-muted-foreground">
                        Shown first under the post; the rest come from the same category and tags.
                      </p>
                    </div>
                    <div className="space-y-1.5">
                      <p className="text-sm font-medium">Linked from</p>
                      <LinkedFromList contentId={id} />
                    </div>
                    <div className="space-y-3 border-t pt-4">
                      <div className="flex items-center justify-between gap-3">
                        <Label htmlFor={`${uid}-featured`}>Featured</Label>
                        <Switch
                          id={`${uid}-featured`}
                          checked={draft.isFeatured}
                          onCheckedChange={(checked) => set("isFeatured", checked)}
                        />
                      </div>
                      <FormField
                        label="Pin position"
                        htmlFor={`${uid}-pin`}
                        hint="Empty: not pinned. 1 shows first on the index page."
                      >
                        <Input
                          id={`${uid}-pin`}
                          type="number"
                          min={1}
                          max={999}
                          value={draft.pinnedRank ?? ""}
                          className="w-28"
                          onChange={(event) => set("pinnedRank", wholeNumber(event.target.value, LIMITS.pinnedRank))}
                        />
                      </FormField>
                      <div className="flex items-center justify-between gap-3">
                        <Label htmlFor={`${uid}-comments`}>Comments</Label>
                        <Switch
                          id={`${uid}-comments`}
                          checked={draft.commentsEnabled}
                          onCheckedChange={(checked) => set("commentsEnabled", checked)}
                        />
                      </div>
                    </div>
                  </CardContent>
                </Card>
              </TabsContent>

              <TabsContent value="seo">
                <Card>
                  <CardContent className="space-y-5">
                    <div className="space-y-2">
                      <p className="text-sm font-medium">In search results</p>
                      <SearchPreview
                        title={draft.seoTitle.trim() || draft.title.trim()}
                        description={draft.seoDescription.trim() || draft.excerpt.trim() || draft.summary.trim()}
                        path={contentPath(type, draft.slug)}
                      />
                    </div>
                    <FormField
                      label="SEO title"
                      htmlFor={`${uid}-seo-title`}
                      hint={
                        <>
                          Empty: the title is used. Around 60 characters shows in full.{" "}
                          <Counter value={draft.seoTitle} max={LIMITS.seoTitle} />
                        </>
                      }
                    >
                      <Input
                        id={`${uid}-seo-title`}
                        value={draft.seoTitle}
                        {...fieldState(`${uid}-seo-title`, draft.seoTitle.length > LIMITS.seoTitle)}
                        placeholder={draft.title}
                        onChange={(event) => set("seoTitle", event.target.value)}
                      />
                    </FormField>
                    <FormField
                      label="Meta description"
                      htmlFor={`${uid}-seo-description`}
                      hint={
                        <>
                          Empty: the excerpt is used. Around 155 characters shows in full.{" "}
                          <Counter value={draft.seoDescription} max={LIMITS.seoDescription} />
                        </>
                      }
                    >
                      <Textarea
                        id={`${uid}-seo-description`}
                        value={draft.seoDescription}
                        {...fieldState(`${uid}-seo-description`, draft.seoDescription.length > LIMITS.seoDescription)}
                        rows={3}
                        placeholder={draft.excerpt}
                        onChange={(event) => set("seoDescription", event.target.value)}
                      />
                    </FormField>
                    <ImageField
                      label="Social image"
                      hint="Empty: one is generated from the title. 1200 × 630."
                      image={og}
                      onPick={() => setPicker("og")}
                      onClear={() => set("ogAssetId", null)}
                    />
                    <FormField
                      label="Canonical URL"
                      htmlFor={`${uid}-canonical`}
                      hint="Only when this post first appeared somewhere else. Empty: this page."
                      error={canonicalProblem(draft.canonicalUrl)}
                    >
                      <Input
                        id={`${uid}-canonical`}
                        type="url"
                        value={draft.canonicalUrl}
                        {...fieldState(`${uid}-canonical`, canonicalProblem(draft.canonicalUrl) !== null)}
                        placeholder="https://"
                        onChange={(event) => set("canonicalUrl", event.target.value)}
                      />
                    </FormField>
                    <div className="flex items-start gap-2">
                      <Checkbox
                        id={`${uid}-noindex`}
                        checked={draft.noindex}
                        onCheckedChange={(checked) => set("noindex", checked === true)}
                      />
                      <div className="grid gap-0.5">
                        <Label htmlFor={`${uid}-noindex`}>Hide from search engines</Label>
                        <p className="text-xs text-muted-foreground">
                          The page stays reachable by link but asks not to be indexed.
                        </p>
                      </div>
                    </div>
                  </CardContent>
                </Card>
              </TabsContent>

              {guide && (
                <TabsContent value="guide">
                  <Card>
                    <CardContent className="space-y-5">
                      <FormField label="Difficulty" htmlFor={`${uid}-difficulty`}>
                        <NativeSelect
                          id={`${uid}-difficulty`}
                          value={draft.difficulty ?? ""}
                          onChange={(event) => set("difficulty", (event.target.value || null) as Difficulty | null)}
                          className="w-full"
                        >
                          <NativeSelectOption value="">Not set</NativeSelectOption>
                          {Object.entries(DIFFICULTIES).map(([value, label]) => (
                            <NativeSelectOption key={value} value={value}>
                              {label}
                            </NativeSelectOption>
                          ))}
                        </NativeSelect>
                      </FormField>
                      <FormField
                        label="Time to complete (minutes)"
                        htmlFor={`${uid}-minutes`}
                        hint={`Reading alone takes about ${derived.minutes} min.`}
                      >
                        <Input
                          id={`${uid}-minutes`}
                          type="number"
                          min={1}
                          value={draft.estimatedMinutes ?? ""}
                          className="w-28"
                          onChange={(event) => set("estimatedMinutes", wholeNumber(event.target.value, LIMITS.estimatedMinutes))}
                        />
                      </FormField>
                      <div className="space-y-2">
                        <Label>Before you start</Label>
                        <ul className="space-y-2">
                          {draft.prerequisites.map((item, index) => (
                            <li key={index} className="flex gap-2">
                              <Input
                                value={item}
                                {...fieldState(`${uid}-prerequisite-${index}`, item.length > LIMITS.prerequisite)}
                                aria-label={`Prerequisite ${index + 1}`}
                                onChange={(event) =>
                                  set(
                                    "prerequisites",
                                    draft.prerequisites.map((p, i) => (i === index ? event.target.value : p)),
                                  )
                                }
                              />
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon"
                                className="size-11 shrink-0 md:size-9"
                                aria-label={`Remove prerequisite ${index + 1}`}
                                onClick={() =>
                                  set(
                                    "prerequisites",
                                    draft.prerequisites.filter((_, i) => i !== index),
                                  )
                                }
                              >
                                <X />
                              </Button>
                            </li>
                          ))}
                        </ul>
                        {draft.prerequisites.map((item, index) => (
                          <TooLong
                            key={index}
                            id={`${uid}-prerequisite-${index}`}
                            value={item}
                            max={LIMITS.prerequisite}
                          />
                        ))}
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          className="h-11 md:h-8"
                          disabled={draft.prerequisites.length >= LIMITS.prerequisites}
                          onClick={() => set("prerequisites", [...draft.prerequisites, ""])}
                        >
                          <Plus aria-hidden />
                          Add prerequisite
                        </Button>
                      </div>
                    </CardContent>
                  </Card>
                </TabsContent>
              )}

              <TabsContent value="checks">
                <Card>
                  <CardContent className="space-y-4 text-sm">
                    {readiness.length === 0 ? (
                      <p className="flex items-center gap-2 text-emerald-700 dark:text-emerald-400">
                        <Check className="size-4" aria-hidden />
                        Ready to publish.
                      </p>
                    ) : (
                      <>
                        {errors.length > 0 && (
                          <div className="space-y-2">
                            <p className="font-medium">Before it can go live</p>
                            <ReadinessList items={errors} />
                          </div>
                        )}
                        {warnings.length > 0 && (
                          <div className="space-y-2">
                            <p className="font-medium">Worth a look</p>
                            <ReadinessList items={warnings} />
                          </div>
                        )}
                      </>
                    )}
                  </CardContent>
                </Card>
              </TabsContent>

              {props.wasPublic && (
                <TabsContent value="performance">
                  <Card>
                    <CardContent className="space-y-4 text-sm">
                      <PerformanceTab stats={props.stats} />
                    </CardContent>
                  </Card>
                </TabsContent>
              )}
            </Tabs>
          </aside>
        </fieldset>

        <ImagePickerDialog
          open={picker !== null}
          onOpenChange={(open) => !open && setPicker(null)}
          purpose="content"
          defaultAlt={draft.title}
          onPick={pickImage}
        />
        <FindReplaceDialog
          open={findOpen}
          onOpenChange={setFindOpen}
          fields={plainFields}
          onReplaceFields={replaceInFields}
        />
      </div>
    </EditorWorkspace>
  );
}
