"use client";

import type { ReactNode } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@repo/ui";
import { useLinkedFrom } from "@/hooks/use-linked-from";
import { breaksLinks, linkingPostHint, takeDownNotes, type LinkingPost } from "@/lib/cms/publish/linked-from";
import { cn } from "@/lib/utils";

const FAILED = "Couldn't check which posts link here.";

function Checking() {
  return (
    <p className="flex items-center gap-2 text-sm text-muted-foreground" role="status">
      <Loader2 className="size-4 animate-spin" aria-hidden />
      Checking which posts link here…
    </p>
  );
}

/** Each opens in its own tab, so the dialog or the draft stays where it is. */
function LinkingPosts({ posts }: { posts: LinkingPost[] }) {
  if (posts.length === 0) return null;
  return (
    <ul className="max-h-48 space-y-1 overflow-y-auto text-sm">
      {posts.map((post) => (
        <li key={post.id}>
          <a
            href={`/content/${post.id}`}
            target="_blank"
            rel="noopener noreferrer"
            className="underline underline-offset-4"
          >
            {post.title}
          </a>{" "}
          <span className="text-xs text-muted-foreground">{linkingPostHint(post)}</span>
        </li>
      ))}
    </ul>
  );
}

/**
 * Goes in a dialog that takes a post off the site: says what links to it, then
 * draws the dialog's buttons. `checking` is over within a few seconds, also
 * when the lookup fails, so it never keeps anyone from taking a post down.
 */
export function TakeDownCheck({
  contentId,
  children,
}: {
  contentId: string;
  children: (check: { checking: boolean; breaks: boolean }) => ReactNode;
}) {
  const { checking, linked } = useLinkedFrom(contentId);
  const breaks = linked !== null && breaksLinks(linked);
  const notes = linked ? takeDownNotes(linked) : [];
  return (
    <>
      {checking ? (
        <Checking />
      ) : !linked ? (
        <p className="text-sm text-amber-600 dark:text-amber-400" role="status">
          {FAILED}
        </p>
      ) : (
        notes.length > 0 && (
          <div className="space-y-2" role="status">
            {notes.map((note) => (
              <p key={note} className={cn("text-sm", !breaks && "text-muted-foreground")}>
                {note}
              </p>
            ))}
            <LinkingPosts posts={linked.posts} />
          </div>
        )
      )}
      {children({ checking, breaks })}
    </>
  );
}

/** The Details tab's list of what links to this post. */
export function LinkedFromList({ contentId }: { contentId: string }) {
  const { checking, linked, retry } = useLinkedFrom(contentId);
  if (checking) return <Checking />;
  if (!linked) {
    return (
      <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
        {FAILED}
        <Button type="button" variant="outline" size="sm" className="h-11 md:h-8" onClick={retry}>
          Try again
        </Button>
      </div>
    );
  }
  return (
    <div className="space-y-2">
      <LinkingPosts posts={linked.posts} />
      {linked.pinned.length > 0 && (
        <p className="text-sm text-muted-foreground">Linked by hand from {linked.pinned.join(" and ")}.</p>
      )}
      {linked.posts.length === 0 && linked.pinned.length === 0 && (
        <p className="text-sm text-muted-foreground">No other post links here.</p>
      )}
    </div>
  );
}
