"use client";

import { useEffect } from "react";
import Link from "next/link";
import { Button } from "@repo/ui";
import TwitchLogin from "@/components/shared/twitch/twitch-login";
import { useReaderComments } from "@/hooks/reader-comments/use-reader-comments";
import type { CommentsPage } from "@/schemas/reader-comments";
import { CommentForm } from "./comment-form";
import { CommentItem } from "./comment-item";
import { CommentsFailed, CommentsPlaceholder } from "./comments-placeholder";

/** The form, or why there is none. */
export function CommentsEntry({
  viewer,
  signIn,
  children,
}: {
  viewer: CommentsPage["viewer"];
  signIn: React.ReactNode;
  children: (name: string) => React.ReactNode;
}) {
  const text = "text-pretty text-sm leading-6 text-muted-foreground";
  if (!viewer) {
    return (
      <div className="flex flex-col items-start gap-4 rounded-xl border border-border p-5 sm:flex-row sm:items-center sm:justify-between">
        <p className={text}>Got a question or a tip? Sign in with Twitch to leave a comment.</p>
        {signIn}
      </div>
    );
  }
  if (viewer.blocked) {
    return (
      <p className={text}>
        You can&apos;t comment here anymore. Think that&apos;s a mistake?{" "}
        <Link href="/contact" className="underline underline-offset-4 hover:text-foreground">
          Tell us
        </Link>
        .
      </p>
    );
  }
  if (!viewer.name) return <p className={text}>Comments go under your Twitch name, and your account has none.</p>;
  return children(viewer.name);
}

/** Everything under the heading. comments-section.tsx loads it when someone gets near. */
export function CommentsPanel({ contentId, path, onClosed }: { contentId: string; path: string; onClosed: () => void }) {
  const { status, page, load, retry, loadMore, loadingMore, moreFailed, hasMore, add, remove } = useReaderComments(contentId);
  const closed = page !== null && !page.open;

  useEffect(() => void load(), [load]);
  useEffect(() => {
    if (closed) onClosed();
  }, [closed, onClosed]);

  if (status === "failed") return <CommentsFailed onRetry={retry} />;
  if (!page || closed) return <CommentsPlaceholder />;
  return (
    <>
      <CommentsEntry
        viewer={page.viewer}
        signIn={
          <TwitchLogin
            redirect={`${path}#comments`}
            text="Sign in to comment"
            source="comments"
            className="min-h-11 shrink-0 sm:min-h-9"
          />
        }
      >
        {(name) => <CommentForm contentId={contentId} name={name} onPosted={add} />}
      </CommentsEntry>
      {page.comments.length === 0 ? (
        <p className="mt-10 text-sm text-muted-foreground">No comments yet. Be the first.</p>
      ) : (
        <ul className="mt-10 space-y-8">
          {page.comments.map((comment) => (
            <CommentItem
              key={comment.id}
              comment={comment}
              canReport={page.viewer !== null && !page.viewer.blocked}
              onDeleted={() => remove(comment.id)}
            />
          ))}
        </ul>
      )}
      {hasMore && (
        <div className="mt-10 flex flex-wrap items-center gap-4 text-sm text-muted-foreground">
          <Button variant="outline" className="min-h-11 sm:min-h-9" disabled={loadingMore} onClick={() => void loadMore()}>
            {loadingMore ? "Loading…" : "Show older comments"}
          </Button>
          {moreFailed && <span role="alert">That didn&apos;t load. Try again?</span>}
        </div>
      )}
    </>
  );
}
