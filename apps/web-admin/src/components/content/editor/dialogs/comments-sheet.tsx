"use client";

import { useEffect, useEffectEvent, useState, type Dispatch, type SetStateAction } from "react";
import { RotateCcw } from "lucide-react";
import { toast } from "sonner";
import {
  Button,
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@repo/ui";
import {
  deleteContentCommentAction,
  listContentCommentsAction,
  resolveContentCommentAction,
} from "@/actions/cms/comments";
import { useActionTransition } from "@/hooks/use-action-transition";
import { guardRequest } from "@/lib/actions/guard-request";
import type { CmsCommentView } from "@/types/cms";
import type { QuotePlace } from "@/lib/cms/editor/comment-quote";
import { countComments } from "@/lib/cms/review";
import type { CommentQuote } from "@/schemas/cms-comments";
import { CommentComposer, ReplyComposer, WHOLE_POST, type CommentSubject } from "./comment-composer";
import { commentElementId, CommentThread, type Thread } from "./comment-thread";
import { useSendComment } from "./use-send-comment";

// Notes admins leave each other on a draft. A comment is about the post as a
// whole, a heading or a text in it. That text goes along as a quote and is
// looked up again (comment-quote.ts): character offsets don't survive rewriting.

/** `comments` come newest first. Threads stay that way; replies read top to bottom. */
function threadsOf(comments: CmsCommentView[]): Thread[] {
  const roots = comments.filter((comment) => !comment.parentId);
  return roots.map((comment) => ({
    comment,
    replies: comments.filter((reply) => reply.parentId === comment.id).reverse(),
  }));
}

/** How long a comment stands out after a link or a quote led back to it. */
const MARK_MS = 3000;

export function CommentsSheet({
  contentId,
  open,
  onOpenChange,
  headings,
  onCountChange,
  linkedId = null,
  subject,
  onSubjectChange,
  findQuote,
  onQuote,
  onClosed,
}: {
  contentId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Headings on the page, to say what a comment is about and to file a new one. */
  headings: { anchor: string; text: string }[];
  onCountChange?: (open: number) => void;
  /** The comment the page's address points to. Shown once, after the first load. */
  linkedId?: string | null;
  /** What the new comment is about. It can come from the text, so it isn't kept here. */
  subject: CommentSubject;
  onSubjectChange: Dispatch<SetStateAction<CommentSubject>>;
  /** Where the text of a comment is now. */
  findQuote: (quote: CommentQuote, anchor: string | null) => QuotePlace;
  /** Goes to the text of a comment, once the sheet is gone. */
  onQuote: (quote: CommentQuote, anchor: string | null) => void;
  /** The sheet is gone, and not for a quote. */
  onClosed: () => void;
}) {
  const [comments, setComments] = useState<CmsCommentView[] | null>(null);
  const [loading, setLoading] = useState(true);
  // Counts up to load again after a failure.
  const [attempt, setAttempt] = useState(0);
  const [draft, setDraft] = useState("");
  const [replyTo, setReplyTo] = useState<string | null>(null);
  const [replyDraft, setReplyDraft] = useState("");
  const [pending, start] = useActionTransition();
  const { send, hasFailed } = useSendComment(contentId);
  // The comment to bring into view after the next load.
  const [link, setLink] = useState<{ id: string; state: "waiting" | "marked" | "gone" } | null>(
    linkedId ? { id: linkedId, state: "waiting" } : null,
  );
  // Set when a quote was pressed: the sheet closes for it, and then the text is shown.
  const [quoted, setQuoted] = useState<{ quote: CommentQuote; anchor: string | null } | null>(null);

  // Same two lines as the effect below, but reachable from an event handler:
  // an effect event can only be called from an effect.
  const apply = useEffectEvent((loaded: CmsCommentView[]) => {
    setComments(loaded);
    onCountChange?.(countComments(loaded).open);
    if (link?.state === "waiting") {
      const there = loaded.some((comment) => comment.id === link.id && !comment.deleted);
      setLink({ id: link.id, state: there ? "marked" : "gone" });
    }
  });

  useEffect(() => {
    if (link?.state !== "marked") return;
    document.getElementById(commentElementId(link.id))?.scrollIntoView({ block: "center" });
    const timer = setTimeout(() => setLink(null), MARK_MS);
    return () => clearTimeout(timer);
  }, [link]);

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

  const add = (body: string, parentId: string | null, about: CommentSubject) =>
    start(async () => {
      if (!(await send(body, parentId, about))) return;
      // Only the box this came from, and only what was sent: the other one, or
      // whatever was typed in the meantime, isn't posted yet.
      if (parentId) {
        setReplyDraft((current) => (current === body ? "" : current));
        setReplyTo((current) => (current === parentId ? null : current));
      } else {
        setDraft((current) => (current === body ? "" : current));
        // The next one isn't about the same words. A heading stays picked.
        if (about.quote) onSubjectChange((current) => (current === about ? WHOLE_POST : current));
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

  const draftFailed = hasFailed(draft, null, subject);
  const replyFailed = hasFailed(replyDraft, replyTo, WHOLE_POST);

  const change = (next: boolean) => {
    // Unless something was written about it, the text or heading was for this visit only.
    if (!next && !draft.trim()) onSubjectChange(WHOLE_POST);
    onOpenChange(next);
  };
  const showQuote = ({ id, quote, anchor }: CmsCommentView) => {
    if (!quote) return;
    setQuoted({ quote, anchor });
    // Back in the comments, it goes on with this one.
    setLink({ id, state: "waiting" });
    change(false);
  };

  const threads = threadsOf(comments ?? []);
  const openThreads = threads.filter((thread) => !thread.comment.resolvedAt);
  const doneThreads = threads.filter((thread) => thread.comment.resolvedAt);

  return (
    <Sheet open={open} onOpenChange={change}>
      <SheetContent
        className="flex w-full flex-col gap-0 overflow-y-auto sm:max-w-md"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          (event.currentTarget as HTMLElement).querySelector("textarea")?.focus();
        }}
        onCloseAutoFocus={(event) => {
          if (!quoted) return onClosed();
          event.preventDefault();
          setQuoted(null);
          onQuote(quoted.quote, quoted.anchor);
        }}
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

        <CommentComposer
          draft={draft}
          onDraftChange={setDraft}
          subject={subject}
          onSubjectChange={onSubjectChange}
          headings={headings}
          pending={pending}
          failed={draftFailed}
          onSend={() => add(draft, null, subject)}
        />

        <div className="flex-1 space-y-4 p-4">
          {link?.state === "gone" && (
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
              <CommentThread
                key={thread.comment.id}
                thread={thread}
                heading={headingText(thread.comment.anchor)}
                marked={link?.state === "marked" ? link.id : null}
                disabled={pending}
                findQuote={findQuote}
                onShowQuote={() => showQuote(thread.comment)}
                onResolve={resolve}
                onDelete={remove}
              >
                {replyTo === thread.comment.id ? (
                  <ReplyComposer
                    draft={replyDraft}
                    onDraftChange={setReplyDraft}
                    pending={pending}
                    failed={replyFailed}
                    onSend={() => add(replyDraft, thread.comment.id, WHOLE_POST)}
                    onCancel={() => setReplyTo(null)}
                  />
                ) : (
                  !thread.comment.resolvedAt && (
                    <Button size="sm" variant="ghost" className="ml-4" onClick={() => setReplyTo(thread.comment.id)}>
                      Reply
                    </Button>
                  )
                )}
              </CommentThread>
            ))
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}
