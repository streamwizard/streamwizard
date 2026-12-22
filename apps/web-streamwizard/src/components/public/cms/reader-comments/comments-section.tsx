"use client";

import { useCallback, useEffect, useRef, useState, type ComponentType } from "react";
import { CommentsFailed, CommentsPlaceholder } from "./comments-placeholder";

/** How far away the comments start loading, so they're usually there on arrival. */
const LOAD_AHEAD = "600px";

type Panel = ComponentType<{ contentId: string; path: string; onClosed: () => void }>;

/**
 * The frame the comments load into. The form, the dialogs and the checks come
 * along with the comments, so an article's first load carries only this. Not
 * next/dynamic: when that can't fetch its file, it takes the article down too.
 */
export function CommentsSection({ contentId, path }: { contentId: string; path: string }) {
  const section = useRef<HTMLElement>(null);
  const [state, setState] = useState<{ panel: Panel | null; failed: boolean; closed: boolean }>({
    panel: null,
    failed: false,
    closed: false,
  });

  const load = useCallback(async () => {
    try {
      const { CommentsPanel } = await import("./comments-panel");
      setState({ panel: CommentsPanel, failed: false, closed: false });
    } catch {
      setState({ panel: null, failed: true, closed: false });
    }
  }, []);
  const close = useCallback(() => setState((now) => ({ ...now, closed: true })), []);

  useEffect(() => {
    const target = section.current;
    if (!target) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry?.isIntersecting) return;
        observer.disconnect();
        void load();
      },
      { rootMargin: LOAD_AHEAD },
    );
    observer.observe(target);
    return () => observer.disconnect();
  }, [load]);

  // Turned off since the page was made.
  if (state.closed) return null;

  const { panel: Panel } = state;
  return (
    // The last thing on the page and never lower than its placeholder, so
    // nothing jumps when the comments arrive. Lines up with the text of the
    // article (cms-article.tsx, the peer): 51rem is its 48 plus the padding.
    <section
      ref={section}
      id="comments"
      aria-labelledby="comments-heading"
      data-nosnippet=""
      className="mx-auto min-h-[27rem] max-w-[51rem] scroll-mt-20 px-4 pb-24 sm:px-6 peer-data-[rail]:max-w-6xl"
    >
      <div className="border-t border-border pt-12">
        <div className="max-w-2xl">
          <h2 id="comments-heading" className="text-2xl font-semibold tracking-tight">
            Comments
          </h2>
          <div className="mt-8">
            {Panel ? (
              <Panel contentId={contentId} path={path} onClosed={close} />
            ) : state.failed ? (
              <CommentsFailed onRetry={() => void load()} />
            ) : (
              <CommentsPlaceholder />
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
