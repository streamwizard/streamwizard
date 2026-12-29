"use client";

import type { ReactNode } from "react";
import { FolderOpen, ImageIcon, SearchX } from "lucide-react";
import { Button, Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@repo/ui";
import { ALL_MEDIA, MEDIA_TYPES, type MediaView } from "@/lib/media/library";

interface MediaEmptyProps {
  view: MediaView;
  /** Nothing in the whole library, not only here. */
  nothingYet: boolean;
  /** This folder has no files of its own, but folders that may. */
  hasFolders: boolean;
  onReset: () => void;
  /** The buttons that fill it. */
  children?: ReactNode;
}

function emptyText({ view, nothingYet, hasFolders }: MediaEmptyProps): { title: string; text: string } {
  const type = view.type === "all" ? "files" : MEDIA_TYPES.find((option) => option.key === view.type)!.label.toLowerCase();
  const everywhere = view.folderId === ALL_MEDIA;
  if (nothingYet || (everywhere && !view.query.trim() && view.type === "all")) return { title: "Nothing here yet", text: "Upload images, sounds or videos, and use them in your overlays, workflows and Discord messages." };
  const looked = everywhere ? "This looked in all your folders." : "This also looked in the folders below this one.";
  if (view.query.trim()) return { title: `Nothing found for "${view.query.trim()}"`, text: "Search looks at the names of your files and folders." };
  if (view.type === "more") return { title: "No fonts or animations here", text: looked };
  if (view.type !== "all") return { title: `No ${type} here`, text: looked };
  if (hasFolders) return { title: "No loose files here", text: "They're in the folders." };
  return { title: "This folder is empty", text: "Drag files onto it, or upload some." };
}

export function MediaEmpty(props: MediaEmptyProps) {
  const { view, nothingYet, onReset, children } = props;
  const { title, text } = emptyText(props);
  const filtered = !nothingYet && (view.query.trim() !== "" || view.type !== "all");
  const Icon = filtered ? SearchX : nothingYet ? ImageIcon : FolderOpen;
  return (
    <Empty>
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <Icon />
        </EmptyMedia>
        <EmptyTitle className="[overflow-wrap:anywhere]">{title}</EmptyTitle>
        <EmptyDescription>{text}</EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        {filtered ? (
          <Button variant="outline" className="h-11 md:h-9" onClick={onReset}>
            {view.query.trim() ? "Clear search" : "Show all types"}
          </Button>
        ) : (
          children
        )}
      </EmptyContent>
    </Empty>
  );
}
