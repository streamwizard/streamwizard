"use client";

import { Check, RotateCcw, Trash2 } from "lucide-react";
import { Badge, Button } from "@repo/ui";
import { ConfirmButton } from "@/components/content/confirm-button";
import type { QuotePlace } from "@/lib/cms/editor/comment-quote";
import { formatLocalTime } from "@/lib/local-time";
import { cn } from "@/lib/utils";
import type { CommentQuote } from "@/schemas/cms-comments";
import type { CmsCommentView } from "@/types/cms";
import { CommentAuthor } from "./comment-author";
import { QuoteLink } from "./comment-quote";

export interface Thread {
  comment: CmsCommentView;
  replies: CmsCommentView[];
}

export const commentElementId = (commentId: string) => `comment-${commentId}`;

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

/** A comment with its replies. */
export function CommentThread({
  thread: { comment, replies },
  heading,
  marked,
  disabled,
  findQuote,
  onShowQuote,
  onResolve,
  onDelete,
  children,
}: {
  thread: Thread;
  /** What the heading it is about says now. */
  heading: string | null;
  /** The comment that stands out for a moment. */
  marked: string | null;
  disabled: boolean;
  findQuote: (quote: CommentQuote, anchor: string | null) => QuotePlace;
  onShowQuote: () => void;
  onResolve: (commentId: string, resolved: boolean) => void;
  onDelete: (commentId: string) => void;
  /** Below the replies: where the next one is written. */
  children: React.ReactNode;
}) {
  const mark = (commentId: string) => commentId === marked && "ring-2 ring-ring";
  return (
    <article
      id={commentElementId(comment.id)}
      className={cn("space-y-2 rounded-lg border p-3", comment.resolvedAt && "opacity-60", mark(comment.id))}
    >
      <header className="flex flex-wrap items-center gap-2">
        {heading && <Badge variant="outline">{heading}</Badge>}
        {!comment.deleted && <Author id={comment.authorId} />}
        <time className="text-xs text-muted-foreground" dateTime={comment.createdAt}>
          {formatLocalTime(comment.createdAt)}
        </time>
        <div className="ml-auto flex items-center gap-1">
          <Button
            variant="ghost"
            size="icon"
            className="size-8"
            disabled={disabled}
            aria-label={comment.resolvedAt ? "Reopen this thread" : "Resolve this thread"}
            onClick={() => onResolve(comment.id, !comment.resolvedAt)}
          >
            {comment.resolvedAt ? <RotateCcw /> : <Check />}
          </Button>
          <DeleteComment comment={comment} replies={replies.length} disabled={disabled} onDelete={onDelete} />
        </div>
      </header>
      {comment.quote && <QuoteLink quote={comment.quote} anchor={comment.anchor} find={findQuote} onShow={onShowQuote} />}
      {comment.deleted ? (
        <p className="text-sm text-muted-foreground italic">Deleted comment</p>
      ) : (
        <p className="text-sm whitespace-pre-wrap">{comment.body}</p>
      )}

      {replies.map((reply) => (
        <div key={reply.id} id={commentElementId(reply.id)} className={cn("ml-4 border-l pl-3", mark(reply.id))}>
          <div className="flex items-center gap-2">
            <Author id={reply.authorId} />
            <time className="text-xs text-muted-foreground" dateTime={reply.createdAt}>
              {formatLocalTime(reply.createdAt)}
            </time>
            <div className="ml-auto">
              <DeleteComment comment={reply} disabled={disabled} onDelete={onDelete} />
            </div>
          </div>
          <p className="text-sm whitespace-pre-wrap">{reply.body}</p>
        </div>
      ))}

      {children}
    </article>
  );
}
