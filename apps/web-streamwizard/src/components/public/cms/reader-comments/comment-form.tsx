"use client";

import { useId, useRef, useState } from "react";
import { Button, Label, Textarea } from "@repo/ui";
import { postReaderCommentAction } from "@/actions/reader-comments/reader-comments";
import { cn } from "@/lib/utils";
import { COMMENT_MAX_LENGTH, cleanCommentText, commentLength, commentTextSchema, type ReaderComment } from "@/schemas/reader-comments";

/** The counter shows from here on. */
const COUNT_FROM = 800;

const POSTED = {
  visible: "Your comment is up.",
  waiting: "Got it. We read your first comment before it goes up. Until then only you can see it.",
};

export function CommentForm({
  contentId,
  name,
  onPosted,
}: {
  contentId: string;
  name: string;
  onPosted: (comment: ReaderComment) => void;
}) {
  const uid = useId();
  const [text, setText] = useState("");
  const [posting, setPosting] = useState(false);
  const [message, setMessage] = useState<{ error: boolean; text: string } | null>(null);
  // The same text keeps its id when it is sent again, so a comment whose
  // answer got lost isn't posted twice.
  const attempt = useRef<{ id: string; text: string } | null>(null);
  const length = commentLength(cleanCommentText(text));

  const post = async () => {
    if (posting) return;
    const checked = commentTextSchema.safeParse(text);
    if (!checked.success) return setMessage({ error: true, text: checked.error.issues[0]!.message });
    if (attempt.current?.text !== text) attempt.current = { id: crypto.randomUUID(), text };
    const { id } = attempt.current;

    setPosting(true);
    setMessage(null);
    try {
      const result = await postReaderCommentAction({ id, contentId, body: text });
      if (!result.success) return setMessage({ error: true, text: result.error });
      attempt.current = null;
      setText("");
      setMessage({ error: false, text: POSTED[result.data.state] });
      onPosted({
        id,
        name,
        team: false,
        body: result.data.body,
        posted_at: new Date().toISOString(),
        state: result.data.state,
        mine: true,
      });
    } catch {
      setMessage({ error: true, text: "That didn't reach us. Your text is still here. Try again?" });
    } finally {
      setPosting(false);
    }
  };

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void post();
      }}
    >
      <Label htmlFor={`${uid}-text`}>Leave a comment</Label>
      <Textarea
        id={`${uid}-text`}
        dir="auto"
        value={text}
        readOnly={posting}
        aria-describedby={`${uid}-hint ${uid}-message`}
        aria-invalid={message?.error || undefined}
        onChange={(event) => setText(event.target.value)}
        className="mt-3 min-h-28 md:text-base"
      />
      <div className="mt-3 flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
        <p id={`${uid}-hint`} className="min-w-0 flex-1 basis-56 text-sm leading-6 text-muted-foreground">
          Everyone can read it, under your Twitch name <bdi className="font-medium text-foreground">{name}</bdi>. Text only,
          links aren&apos;t clickable.
        </p>
        <div className="flex items-center gap-4">
          {length >= COUNT_FROM && (
            <span className={cn("text-sm tabular-nums text-muted-foreground", length > COMMENT_MAX_LENGTH && "text-destructive")}>
              {length} / {COMMENT_MAX_LENGTH}
            </span>
          )}
          <Button type="submit" className="min-h-11 sm:min-h-9" disabled={posting || length === 0}>
            {posting ? "Posting…" : "Post comment"}
          </Button>
        </div>
      </div>
      <p
        id={`${uid}-message`}
        role="status"
        className={cn("text-sm leading-6", message && "mt-3", message?.error ? "text-destructive" : "text-foreground")}
      >
        {message?.text}
      </p>
    </form>
  );
}
