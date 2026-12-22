"use client";

import { memo, useMemo, type ComponentProps } from "react";
import { CommentsSheet } from "@/components/content/editor/dialogs/comments-sheet";
import { useOverview } from "./draft-overview";

/** The comments, which can point at the headings as they are now. */
export const PostComments = memo(function PostComments(props: Omit<ComponentProps<typeof CommentsSheet>, "headings">) {
  const { toc } = useOverview();
  const headings = useMemo(
    () => toc.map((entry) => ({ anchor: entry.anchor, text: entry.text || "Untitled heading" })),
    [toc],
  );
  return <CommentsSheet {...props} headings={headings} />;
});
