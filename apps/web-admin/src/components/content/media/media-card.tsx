"use client";

import { Copy, Focus, ImageUp, Pencil, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { needsAltText } from "@repo/cms";
import { Badge, Button } from "@repo/ui";
import { deleteCmsAssetAction, deleteCmsAssetFromVersionsAction } from "@/actions/cms/media";
import { useActionTransition } from "@/hooks/use-action-transition";
import type { CmsMediaItem } from "@/lib/cms/media/media-items";
import { usageLabel, usageState, type ImageUse } from "@/lib/cms/media/usage";
import { formatFileSize } from "@/lib/format";
import { CmsThumbnail } from "../cms-thumbnail";
import { ConfirmButton } from "../confirm-button";

/** `uses`: every post and author with the image. Without any it is safe to delete. */
export type LibraryItem = CmsMediaItem & { uses: ImageUse[] };

const STAYS_CACHED =
  "You can't undo this. Someone who already has its link may still see it for up to a year, because browsers and the CDN keep a copy.";

interface MediaCardProps {
  item: LibraryItem;
  onEdit: () => void;
  onShowUses: () => void;
  onFocus: () => void;
  /** Not there while uploads are off. */
  onReplace?: () => void;
  onChanged: () => void;
}

/** One image in the library, with everything you can do to it. */
export function MediaCard({ item, onEdit, onShowUses, onFocus, onReplace, onChanged }: MediaCardProps) {
  const [pending, start] = useActionTransition();
  const usage = usageState(item.uses);

  const remove = () =>
    start(async () => {
      const result = await (usage === "versions"
        ? deleteCmsAssetFromVersionsAction({ id: item.id })
        : deleteCmsAssetAction(item.id));
      if (result.error) return void toast.error(result.error);
      toast.success("Deleted.");
      onChanged();
    });

  const copy = async () => {
    await navigator.clipboard.writeText(item.url);
    toast.success("URL copied.");
  };

  return (
    <li className="flex flex-col overflow-hidden rounded-lg border bg-card">
      <CmsThumbnail item={item} sizes="(min-width: 640px) 400px, 100vw" />
      <div className="flex flex-1 flex-col gap-1.5 p-3 text-sm">
        <div className="flex items-start justify-between gap-2">
          <span className="truncate font-medium" title={item.fileName}>
            {item.fileName}
          </span>
          {usage === "unused" && (
            <Badge variant="outline" className="shrink-0 text-xs">
              {usageLabel(item.uses)}
            </Badge>
          )}
        </div>
        <p className="text-xs text-muted-foreground tabular-nums">
          {item.width && item.height ? `${item.width} × ${item.height} · ` : ""}
          {formatFileSize(item.sizeBytes)}
        </p>
        {needsAltText(item) ? (
          <p className="text-xs text-amber-700 dark:text-amber-400">Needs alt text</p>
        ) : (
          <p className={item.decorative ? "text-xs italic text-muted-foreground" : "line-clamp-2 text-xs"}>
            {item.decorative ? "Decorative" : item.alt}
          </p>
        )}
        {usage !== "unused" && (
          <Button
            variant="link"
            size="sm"
            className="h-11 justify-start self-start px-0 text-xs md:h-6"
            onClick={onShowUses}
          >
            {usageLabel(item.uses)}
          </Button>
        )}
        <div className="mt-auto flex flex-wrap items-center gap-1 pt-1">
          <Button variant="ghost" size="sm" className="h-11 md:h-8" onClick={onEdit}>
            <Pencil aria-hidden />
            Alt text
          </Button>
          <Button
            variant="ghost"
            size="icon"
            className="size-11 md:size-8"
            onClick={copy}
            aria-label={`Copy URL of ${item.fileName}`}
          >
            <Copy />
          </Button>
          {item.url && (
            <Button
              variant="ghost"
              size="icon"
              className="size-11 md:size-8"
              onClick={onFocus}
              aria-label={`Focus point of ${item.fileName}`}
              title="Focus point"
            >
              <Focus />
            </Button>
          )}
          {onReplace && (
            <Button
              variant="ghost"
              size="icon"
              className="size-11 md:size-8"
              onClick={onReplace}
              aria-label={`Replace ${item.fileName}`}
            >
              <ImageUp />
            </Button>
          )}
          {usage !== "used" && (
            <ConfirmButton
              title={`Delete ${item.fileName}?`}
              description={
                usage === "versions"
                  ? `Only old versions use it. If you delete it, restoring one of them leaves a gap. ${STAYS_CACHED}`
                  : `Nothing uses it. ${STAYS_CACHED}`
              }
              confirmLabel={usage === "versions" ? "Delete anyway" : "Delete"}
              onConfirm={remove}
            >
              <Button
                variant="ghost"
                size="icon"
                className="ml-auto size-11 md:size-8"
                disabled={pending}
                aria-label={`Delete ${item.fileName}`}
              >
                <Trash2 />
              </Button>
            </ConfirmButton>
          )}
        </div>
      </div>
    </li>
  );
}
