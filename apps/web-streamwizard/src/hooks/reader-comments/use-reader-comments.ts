"use client";

import { useCallback, useState } from "react";
import { commentsPageSchema, COMMENTS_MAX_PAGE, type CommentsPage, type ReaderComment } from "@/schemas/reader-comments";

export type CommentsStatus = "loading" | "ready" | "failed";

async function fetchPage(contentId: string, page: number): Promise<CommentsPage> {
  const response = await fetch(`/api/reader-comments/${contentId}?page=${page}`);
  if (!response.ok) throw new Error(`comments: ${response.status}`);
  return commentsPageSchema.parse(await response.json());
}

/** Pages follow the newest comments, so one posted in between pushes the last of a page onto the next. */
export function appendPage(shown: ReaderComment[], next: ReaderComment[]): ReaderComment[] {
  const known = new Set(shown.map((comment) => comment.id));
  return [...shown, ...next.filter((comment) => !known.has(comment.id))];
}

/** The comments of one post, a page at a time. load() gets the first page. */
export function useReaderComments(contentId: string) {
  const [status, setStatus] = useState<CommentsStatus>("loading");
  const [page, setPage] = useState<CommentsPage | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreFailed, setMoreFailed] = useState(false);
  const [loadedPages, setLoadedPages] = useState(0);

  const load = useCallback(async () => {
    try {
      setPage(await fetchPage(contentId, 1));
      setLoadedPages(1);
      setStatus("ready");
    } catch {
      setStatus("failed");
    }
  }, [contentId]);

  const retry = () => {
    setStatus("loading");
    void load();
  };

  const loadMore = async () => {
    setLoadingMore(true);
    setMoreFailed(false);
    try {
      const next = await fetchPage(contentId, loadedPages + 1);
      setLoadedPages(loadedPages + 1);
      setPage((shown) => shown && { ...next, viewer: shown.viewer, comments: appendPage(shown.comments, next.comments) });
    } catch {
      setMoreFailed(true);
    } finally {
      setLoadingMore(false);
    }
  };

  const change = (comments: (shown: ReaderComment[]) => ReaderComment[]) =>
    setPage((shown) => shown && { ...shown, comments: comments(shown.comments) });

  return {
    status,
    page,
    load,
    retry,
    loadMore,
    loadingMore,
    moreFailed,
    hasMore: Boolean(page?.has_more) && loadedPages < COMMENTS_MAX_PAGE,
    add: (comment: ReaderComment) => change((shown) => [comment, ...shown.filter((other) => other.id !== comment.id)]),
    remove: (id: string) => change((shown) => shown.filter((comment) => comment.id !== id)),
  };
}
