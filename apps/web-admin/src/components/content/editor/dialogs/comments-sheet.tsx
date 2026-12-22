"use client";

import { useEffect, useEffectEvent, useRef, useState } from "react";
import { Check, Loader2, MessageSquare, RotateCcw, Trash2 } from "lucide-react";
import { toast } from "sonner";
import {
  Badge,
  Button,
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@repo/ui";
import {
  addContentCommentAction,
  deleteContentCommentAction,
  listContentCommentsAction,
  resolveContentCommentAction,
} from "@/actions/cms/comments";
import { useActionTransition } from "@/hooks/use-action-transition";
import { guardRequest } from "@/lib/actions/guard-request";
import type { CmsCommentView } from "@/types/cms";
import { ConfirmButton } from "@/components/content/confirm-button";
import { countComments } from "@/lib/cms/review";
import { formatLocalTime } from "@/lib/local-time";
import { cn } from "@/lib/utils";
import { CommentAuthor } from "./comment-author";
import { MentionTextarea } from "./mention-textarea";

// Notes admins leave each other on a draft. A comment is about a heading or
// about the post as a whole, never about a stretch of text: anchors survive
// rewriting, character offsets don't.

interface Thread {
  comment: CmsCommentView;
  replies: CmsCommentView[];
}

/** `comments` come newest first. Threads stay that way; replies read top to bottom. */
function threadsOf(comments: CmsCommentView[]): Thread[] {
  const roots = comments.filter((comment) => !comment.parentId);
  return roots.map((comment) => ({
    comment,
    replies: comments.filter((reply) => reply.parentId === comment.id).reverse(),
  }));
}

/** How long the comment a link points to stands out. */
const MARK_MS = 3000;

const elementId = (commentId: string) => `comment-${commentId}`;

/** What makes two attempts the same comment. */
const attemptKey = (body: string, parentId: string | null, anchor: string | null) =>
  JSON.stringify([body.trim(), parentId, anchor]);

function NotSent() {
  return (
    <p role="alert" className="text-sm text-destructive">
      That may not have been sent. Trying again won&apos;t post it twice.
    </p>
  );
}

function Author({ id }: { id: string | null }) {
  if (id) return <CommentAuthor id={id} />;
  return <span className="text-xs text-muted-foreground">A deleted account</span>;
}

function DeleteComment({
  comment,
  replies = 0,
  disabled,
  onDelete,
}: {
  comment: CmsCommentView;
  replies?: number;
  disabled: boolean;
  onDelete: (commentId: string) => void;
}) {
  // The server refuses the others too; this only keeps a button that can't work off the screen.
  if (!comment.canDelete) return null;
  return (
    <ConfirmButton
      title="Delete this comment?"
      description={
        replies > 0
          ? "The text is gone for good. The replies stay, under \"Deleted comment\"."
          : "It's gone for good."
      }
      onConfirm={() => onDelete(comment.id)}
    >
      <Button variant="ghost" size="icon" className="size-8" disabled={disabled} aria-label="Delete this comment">
        <Trash2 />
      </Button>
    </ConfirmButton>
  );
}

export function CommentsSheet({
  contentId,
  open,
  onOpenChange,
  headings,
  onCountChange,
  linkedId = null,
}: {
  contentId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Headings on the page, to say what a comment is about and to file a new one. */
  headings: { anchor: string; text: string }[];
  onCountChange?: (open: number) => void;
  /** The comment the page's address points to. Shown once, after the first load. */
  linkedId?: string | null;
}) {
  const [comments, setComments] = useState<CmsCommentView[] | null>(null);
  const [loading, setLoading] = useState(true);
  // Counts up to load again after a failure.
  const [attempt, setAttempt] = useState(0);
  const [draft, setDraft] = useState("");
  const [about, setAbout] = useState<string>("");
  const [replyTo, setReplyTo] = useState<string | null>(null);
  const [replyDraft, setReplyDraft] = useState("");
  const [pending, start] = useActionTransition();
  // Per comment that is being sent: its id, which stays the same until it's in.
  const attempts = useRef(new Map<string, string>());
  // The ones that failed, by the same key.
  const [failed, setFailed] = useState<string[]>([]);
  const [link, setLink] = useState<"waiting" | "marked" | "gone" | null>(linkedId ? "waiting" : null);

  // Same two lines as the effect below, but reachable from an event handler:
  // an effect event can only be called from an effect.
  const apply = useEffectEvent((loaded: CmsCommentView[]) => {
    setComments(loaded);
    onCountChange?.(countComments(loaded).open);
    if (link === "waiting") {
      setLink(loaded.some((comment) => comment.id === linkedId && !comment.deleted) ? "marked" : "gone");
    }
  });

  useEffect(() => {
    if (link !== "marked" || !linkedId) return;
    document.getElementById(elementId(linkedId))?.scrollIntoView({ block: "center" });
    const timer = setTimeout(() => setLink(null), MARK_MS);
    return () => clearTimeout(timer);
  }, [link, linkedId]);

  const load = async () => {
    const result = await listContentCommentsAction(contentId);
    if (result.error) return void toast.error(result.error);
    setComments(result.comments);
    onCountChange?.(countComments(result.comments).open);
  };

  // Reloading when the sheet opens is enough: comments move at human speed.
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    void (async () => {
      const result = await guardRequest(() => listContentCommentsAction(contentId));
      if (cancelled || !result) return;
      if (result.error) return void toast.error(result.error);
      apply(result.comments);
    })().finally(() => {
      if (!cancelled) setLoading(false);
    });
    return () => {
      cancelled = true;
      setLoading(true);
    };
  }, [open, contentId, attempt]);

  const add = (body: string, parentId: string | null, anchor: string | null) =>
    start(async () => {
      const key = attemptKey(body, parentId, anchor);
      const id = attempts.current.get(key) ?? crypto.randomUUID();
      attempts.current.set(key, id);
      const result = await guardRequest(() => addContentCommentAction({ id, contentId, body, parentId, anchor }));
      if (!result || result.error) {
        if (result?.error) toast.error(result.error);
        return setFailed((current) => [...current, key]);
      }
      attempts.current.delete(key);
      setFailed((current) => current.filter((one) => one !== key));
      // Only the box this came from, and only what was sent: the other one, or
      // whatever was typed in the meantime, isn't posted yet.
      if (parentId) {
        setReplyDraft((current) => (current === body ? "" : current));
        setReplyTo((current) => (current === parentId ? null : current));
      } else {
        setDraft((current) => (current === body ? "" : current));
      }
      await load();
    });

  const resolve = (commentId: string, resolved: boolean) =>
    start(async () => {
      const result = await resolveContentCommentAction(contentId, commentId, resolved);
      if (result.error) return void toast.error(result.error);
      await load();
    });

  const remove = (commentId: string) =>
    start(async () => {
      const result = await deleteContentCommentAction(contentId, commentId);
      if (result.error) return void toast.error(result.error);
      await load();
    });

  const headingText = (anchor: string | null) =>
    anchor ? (headings.find((heading) => heading.anchor === anchor)?.text ?? "a heading that's gone") : null;

  const draftFailed = failed.includes(attemptKey(draft, null, about || null));
  const replyFailed = failed.includes(attemptKey(replyDraft, replyTo, null));
  const mark = (commentId: string) => link === "marked" && commentId === linkedId && "ring-2 ring-ring";

  const threads = threadsOf(comments ?? []);
  const openThreads = threads.filter((thread) => !thread.comment.resolvedAt);
  const doneThreads = threads.filter((thread) => thread.comment.resolvedAt);

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        className="flex w-full flex-col gap-0 overflow-y-auto sm:max-w-md"
        // Escape closes an open list of admins first, not the sheet around it.
        onEscapeKeyDown={(event) => {
          if (event.target instanceof HTMLElement && event.target.hasAttribute("aria-controls")) event.preventDefault();
        }}
      >
        <SheetHeader>
          <SheetTitle>Comments</SheetTitle>
          <SheetDescription>
            Notes for whoever picks this up next. Readers never see them, and they don&apos;t hold up publishing.
          </SheetDescription>
        </SheetHeader>

        <div className="space-y-3 border-b p-4">
          <MentionTextarea
            value={draft}
            rows={3}
            maxLength={4000}
            placeholder="What needs saying? Type @ to mention an admin."
            aria-label="New comment"
            onValueChange={setDraft}
          />
          <div className="flex flex-wrap items-center gap-2">
            <select
              value={about}
              aria-label="What it's about"
              className="h-9 min-w-0 flex-1 rounded-md border bg-background px-2 text-sm"
              onChange={(event) => setAbout(event.target.value)}
            >
              <option value="">The whole post</option>
              {headings.map((heading) => (
                <option key={heading.anchor} value={heading.anchor}>
                  {heading.text}
                </option>
              ))}
            </select>
            <Button
              className="h-9"
              disabled={pending || !draft.trim()}
              onClick={() => add(draft, null, about || null)}
            >
              {pending ? <Loader2 className="animate-spin" aria-hidden /> : <MessageSquare aria-hidden />}
              {draftFailed ? "Try again" : "Comment"}
            </Button>
          </div>
          {draftFailed && <NotSent />}
        </div>

        <div className="flex-1 space-y-4 p-4">
          {link === "gone" && (
            <p role="status" className="text-sm text-muted-foreground">
              That comment is gone.
            </p>
          )}
          {comments === null ? (
            loading ? (
              <p className="text-sm text-muted-foreground">Loading…</p>
            ) : (
              <div className="flex flex-wrap items-center gap-2" role="alert">
                <p className="text-sm text-muted-foreground">Couldn&apos;t load the comments.</p>
                <Button size="sm" variant="outline" onClick={() => setAttempt((count) => count + 1)}>
                  <RotateCcw aria-hidden />
                  Try again
                </Button>
              </div>
            )
          ) : threads.length === 0 ? (
            <p className="text-sm text-muted-foreground">Nothing yet.</p>
          ) : (
            [...openThreads, ...doneThreads].map((thread) => (
              <article
                key={thread.comment.id}
                id={elementId(thread.comment.id)}
                className={cn(
                  "space-y-2 rounded-lg border p-3",
                  thread.comment.resolvedAt && "opacity-60",
                  mark(thread.comment.id),
                )}
              >
                <header className="flex flex-wrap items-center gap-2">
                  {thread.comment.anchor && <Badge variant="outline">{headingText(thread.comment.anchor)}</Badge>}
                  {!thread.comment.deleted && <Author id={thread.comment.authorId} />}
                  <time className="text-xs text-muted-foreground" dateTime={thread.comment.createdAt}>
                    {formatLocalTime(thread.comment.createdAt)}
                  </time>
                  <div className="ml-auto flex items-center gap-1">
                    <Button
                      variant="ghost"
                      size="icon"
                      className="size-8"
                      disabled={pending}
                      aria-label={thread.comment.resolvedAt ? "Reopen this thread" : "Resolve this thread"}
                      onClick={() => resolve(thread.comment.id, !thread.comment.resolvedAt)}
                    >
                      {thread.comment.resolvedAt ? <RotateCcw /> : <Check />}
                    </Button>
                    <DeleteComment
                      comment={thread.comment}
                      replies={thread.replies.length}
                      disabled={pending}
                      onDelete={remove}
                    />
                  </div>
                </header>
                {thread.comment.deleted ? (
                  <p className="text-sm text-muted-foreground italic">Deleted comment</p>
                ) : (
                  <p className="text-sm whitespace-pre-wrap">{thread.comment.body}</p>
                )}

                {thread.replies.map((reply) => (
                  <div
                    key={reply.id}
                    id={elementId(reply.id)}
                    className={cn("ml-4 border-l pl-3", mark(reply.id))}
                  >
                    <div className="flex items-center gap-2">
                      <Author id={reply.authorId} />
                      <time className="text-xs text-muted-foreground" dateTime={reply.createdAt}>
                        {formatLocalTime(reply.createdAt)}
                      </time>
                      <div className="ml-auto">
                        <DeleteComment comment={reply} disabled={pending} onDelete={remove} />
                      </div>
                    </div>
                    <p className="text-sm whitespace-pre-wrap">{reply.body}</p>
                  </div>
                ))}

                {replyTo === thread.comment.id ? (
                  <div className="ml-4 space-y-2">
                    <MentionTextarea
                      value={replyDraft}
                      rows={2}
                      maxLength={4000}
                      autoFocus
                      aria-label="Reply"
                      onValueChange={setReplyDraft}
                    />
                    <div className="flex gap-2">
                      <Button
                        size="sm"
                        disabled={pending || !replyDraft.trim()}
                        onClick={() => add(replyDraft, thread.comment.id, null)}
                      >
                        {replyFailed ? "Try again" : "Reply"}
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => setReplyTo(null)}>
                        Cancel
                      </Button>
                    </div>
                    {replyFailed && <NotSent />}
                  </div>
                ) : (
                  !thread.comment.resolvedAt && (
                    <Button size="sm" variant="ghost" className="ml-4" onClick={() => setReplyTo(thread.comment.id)}>
                      Reply
                    </Button>
                  )
                )}
              </article>
            ))
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}
