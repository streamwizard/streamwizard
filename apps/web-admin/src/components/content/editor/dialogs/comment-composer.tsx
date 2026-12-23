"use client";

import { Loader2, MessageSquare, X } from "lucide-react";
import { Button, IconButton } from "@repo/ui";
import type { CommentQuote } from "@/schemas/cms-comments";
import { QuotedText } from "./comment-quote";
import { MentionTextarea } from "./mention-textarea";

/** What a new comment is about: a text, else a heading, else the whole post. */
export interface CommentSubject {
  quote: CommentQuote | null;
  /** The heading it is filed under, also with a quote. */
  anchor: string | null;
  /** Something without text was selected, like an image. */
  wordless?: boolean;
}

export const WHOLE_POST: CommentSubject = { quote: null, anchor: null };

function NotSent() {
  return (
    <p role="alert" className="text-sm text-destructive">
      That may not have been sent. Trying again won&apos;t post it twice.
    </p>
  );
}

interface ComposerProps {
  draft: string;
  onDraftChange: (draft: string) => void;
  pending: boolean;
  /** The last attempt with this text. */
  failed: boolean;
  onSend: () => void;
}

/** The box a new comment is written in. */
export function CommentComposer({
  draft,
  onDraftChange,
  subject,
  onSubjectChange,
  headings,
  pending,
  failed,
  onSend,
}: ComposerProps & {
  subject: CommentSubject;
  onSubjectChange: (subject: CommentSubject) => void;
  headings: { anchor: string; text: string }[];
}) {
  const { quote, anchor, wordless } = subject;
  return (
    <div className="space-y-3 border-b p-4">
      {quote && (
        <div className="flex items-start gap-2">
          <blockquote className="min-w-0 flex-1">
            <span className="sr-only">About this text: </span>
            <QuotedText quote={quote} />
          </blockquote>
          <IconButton
            type="button"
            variant="ghost"
            className="-my-2"
            label="Don't quote this text"
            onClick={(event) => {
              // This button goes away with the quote.
              event.currentTarget.closest("[role=dialog]")?.querySelector("textarea")?.focus();
              onSubjectChange({ quote: null, anchor });
            }}
          >
            <X />
          </IconButton>
        </div>
      )}
      {wordless && (
        <p role="status" className="text-sm text-muted-foreground">
          Only text can be quoted, so say in the comment what you selected.
        </p>
      )}
      <MentionTextarea
        value={draft}
        rows={3}
        maxLength={4000}
        placeholder="What needs saying? Type @ to mention an admin."
        aria-label="New comment"
        onValueChange={onDraftChange}
      />
      <div className="flex flex-wrap items-center gap-2">
        {!quote && (
          <select
            value={anchor ?? ""}
            aria-label="What it's about"
            className="h-9 min-w-0 flex-1 rounded-md border bg-background px-2 text-sm"
            onChange={(event) => onSubjectChange({ quote: null, anchor: event.target.value || null })}
          >
            <option value="">The whole post</option>
            {headings.map((heading) => (
              <option key={heading.anchor} value={heading.anchor}>
                {heading.text}
              </option>
            ))}
          </select>
        )}
        <Button className="ml-auto h-9" disabled={pending || !draft.trim()} onClick={onSend}>
          {pending ? <Loader2 className="animate-spin" aria-hidden /> : <MessageSquare aria-hidden />}
          {failed ? "Try again" : "Comment"}
        </Button>
      </div>
      {failed && <NotSent />}
    </div>
  );
}

/** The box a reply is written in. */
export function ReplyComposer({
  draft,
  onDraftChange,
  pending,
  failed,
  onSend,
  onCancel,
}: ComposerProps & { onCancel: () => void }) {
  return (
    <div className="ml-4 space-y-2">
      <MentionTextarea
        value={draft}
        rows={2}
        maxLength={4000}
        autoFocus
        aria-label="Reply"
        onValueChange={onDraftChange}
      />
      <div className="flex gap-2">
        <Button size="sm" disabled={pending || !draft.trim()} onClick={onSend}>
          {failed ? "Try again" : "Reply"}
        </Button>
        <Button size="sm" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </div>
      {failed && <NotSent />}
    </div>
  );
}
