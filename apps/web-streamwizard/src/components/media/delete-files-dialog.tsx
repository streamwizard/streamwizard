"use client";

import { Skeleton } from "@repo/ui";
import { Code, Layers, MessageSquare, Workflow, type LucideIcon } from "lucide-react";
import { DeleteDialog } from "@/components/media/delete-dialog";
import { useMediaUses, type MediaUses } from "@/hooks/media/use-media-uses";
import { countOf } from "@/lib/media/library";
import { usedFiles } from "@/lib/media/media-uses";
import type { MediaUse, UserAsset } from "@/types/media";

const KINDS: Record<MediaUse["kind"], { icon: LucideIcon; label: string }> = {
  overlay: { icon: Layers, label: "Overlay" },
  widget: { icon: Code, label: "Widget" },
  workflow: { icon: Workflow, label: "Workflow" },
  discord: { icon: MessageSquare, label: "Discord" },
};

export function deleteDescription(found: MediaUses, one: boolean): string {
  const it = one ? "it" : "them";
  if (found.state === "loading") return `Checking what uses ${it}…`;
  if (found.state === "failed") {
    return `Couldn't check what uses ${it}. Anything that does will lose ${it}. This can't be undone.`;
  }
  if (found.uses.length === 0) {
    return `None of your overlays, widgets, workflows or Discord messages use ${it}. This can't be undone.`;
  }
  const places = countOf(found.uses.length, "place");
  return `Still used in ${places}, which will lose ${it}. This can't be undone.`;
}

/** The places, each opening in a new tab so the question stays where it is. */
export function MediaUseList({ uses, files }: { uses: MediaUse[]; files: UserAsset[] }) {
  return (
    <ul aria-label="Used in" className="max-h-60 divide-y divide-border overflow-y-auto rounded-lg border border-border">
      {uses.map((use) => {
        const { icon: Icon, label } = KINDS[use.kind];
        return (
          <li key={use.href}>
            <a
              href={use.href}
              target="_blank"
              rel="noreferrer"
              className="flex min-h-11 items-center gap-3 px-3 py-2 outline-none hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-inset focus-visible:ring-ring/50"
            >
              <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium">{use.name}</span>
                <span className="block truncate text-xs text-muted-foreground">
                  {files.length === 1 ? label : `${label}, uses ${usedFiles(use, files)}`}
                </span>
              </span>
              <span className="sr-only">(opens in a new tab)</span>
            </a>
          </li>
        );
      })}
    </ul>
  );
}

interface DeleteFilesDialogProps {
  files: UserAsset[];
  onDelete: () => Promise<void>;
  onClose: () => void;
}

export function DeleteFilesDialog({ files, onDelete, onClose }: DeleteFilesDialogProps) {
  const found = useMediaUses(files);
  const [first] = files;
  const one = files.length === 1;
  return (
    <DeleteDialog
      title={one && first ? `Delete ${first.file_name}?` : `Delete ${countOf(files.length, "file")}?`}
      description={deleteDescription(found, one)}
      action={one ? "Delete file" : "Delete files"}
      waiting={found.state === "loading"}
      onDelete={onDelete}
      onClose={onClose}
    >
      {found.state === "loading" && <Skeleton className="h-11 rounded-lg" />}
      {found.state === "ready" && found.uses.length > 0 && <MediaUseList uses={found.uses} files={files} />}
    </DeleteDialog>
  );
}
