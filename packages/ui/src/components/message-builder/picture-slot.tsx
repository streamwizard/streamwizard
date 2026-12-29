"use client";

import { useRef, useState } from "react";
import { ImagePlus } from "lucide-react";
import type { MessagePicture } from "@repo/discord-message";
import { cn } from "../../lib/utils";
import { Popover, PopoverContent, PopoverTrigger } from "../ui/popover";
import { EDIT_ONLY } from "./element-shell";
import { FileInput } from "./file-input";
import { PictureList, PictureRow, pictureUrl, Spinner } from "./picture-list";
import { preparePicture } from "./prepare-picture";
import type { PickImage, PictureChoice } from "./types";
import { usePictureUpload } from "./use-picture-upload";

// How Discord shows each of them. `max`: how large we keep an upload, three times that size.
const KINDS = {
  icon: { max: 128, empty: "size-6 rounded-full", filled: "size-6 rounded-full", image: "size-full rounded-full object-cover" },
  corner: { max: 256, empty: "size-14 rounded-[4px] sm:size-20", filled: "rounded-[4px]", image: "max-h-14 max-w-14 rounded-[4px] sm:max-h-20 sm:max-w-20" },
  large: { max: 1600, empty: "h-20 w-full max-w-[400px] rounded-[4px]", filled: "max-w-full rounded-[4px]", image: "max-h-[300px] max-w-full rounded-[4px] sm:max-w-[400px]" },
} as const;

interface PictureSlotProps {
  kind: keyof typeof KINDS;
  /** "Author's picture": what it is. */
  label: string;
  /** Shows it as a line with these words, for the panel next to the message. */
  row?: string;
  value: MessagePicture | undefined;
  choices: readonly PictureChoice[];
  onChange: (picture: MessagePicture | undefined) => void;
  /** Left out where there is no storage for uploads. */
  onUpload?: (file: File) => Promise<string>;
  /** Opens the app's window to upload or pick one. */
  onPick?: PickImage;
  disabled?: boolean;
  className?: string;
}

/** The place of a picture in an embed: a box with a dashed line until there is one. Click it, or drop a picture on it. */
export function PictureSlot({ kind, label, row, value, choices, onChange, onUpload, onPick, disabled, className }: PictureSlotProps) {
  const [open, setOpen] = useState(false);
  const [dropping, setDropping] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const { max, empty, filled, image } = KINDS[kind];
  const { upload, choose, uploading, error } = usePictureUpload({
    store: onUpload,
    pick: onPick,
    prepare: (file) => preparePicture(file, max),
    onStored: (url) => onChange({ url }),
  });

  const url = pictureUrl(value, choices);
  if (!url && !onUpload && choices.length === 0) return null;

  // The menu says what went wrong.
  const take = async (file: File | undefined) => file && setOpen(!(await upload(file)));
  /** The menu is away while the app's window is open, and back only to say what went wrong. */
  const findPicture = async () => {
    if (!choose) return fileInput.current?.click();
    setOpen(false);
    if (!(await choose())) setOpen(true);
  };
  const pick = (picture: MessagePicture | undefined) => {
    onChange(picture);
    setOpen(false);
  };
  const holdsFile = (e: React.DragEvent) => Boolean(onUpload) && !disabled && !uploading && e.dataTransfer.types.includes("Files");
  const name = url ? `Change ${label}` : `Add ${label}`;

  const drop: Pick<React.ComponentProps<"button">, "onDragOver" | "onDragLeave" | "onDrop"> = {
    onDragOver: (e) => {
      if (!holdsFile(e)) return;
      e.preventDefault();
      setDropping(true);
    },
    onDragLeave: () => setDropping(false),
    onDrop: (e) => {
      if (!holdsFile(e)) return;
      e.preventDefault();
      setDropping(false);
      void take(e.dataTransfer.files[0]);
    },
  };

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        // With nothing else to pick from there is no need for a menu.
        if (next && !value && choices.length === 0 && !error) findPicture();
        else setOpen(next);
      }}
    >
      <PopoverTrigger asChild>
        {row ? (
          <PictureRow
            url={uploading ? undefined : url}
            Icon={uploading ? Spinner : ImagePlus}
            label={row}
            action={uploading ? "Uploading" : url ? "Change" : "Add"}
            disabled={disabled || uploading}
            {...drop}
            className={cn(dropping && "bg-accent", className)}
          />
        ) : (
          <button
            type="button"
            disabled={disabled || uploading}
            aria-label={name}
            title={name}
            {...drop}
            className={cn(
              "relative flex shrink-0 items-center justify-center overflow-hidden outline-offset-2 focus-visible:outline-2 focus-visible:outline-[#5865f2]",
              url
                ? cn(filled, "enabled:hover:opacity-80")
                : cn(empty, "gap-2 border border-dashed border-white/25 text-xs text-[#949ba4] enabled:hover:border-white/50 enabled:hover:text-white", EDIT_ONLY),
              dropping && "border-white bg-white/10 opacity-80",
              className,
            )}
          >
            {url ? (
              // eslint-disable-next-line @next/next/no-img-element -- an upload on our CDN or a Discord avatar
              <img src={url} alt="" className={image} />
            ) : (
              !uploading && <ImagePlus aria-hidden className={kind === "icon" ? "size-3" : "size-5"} />
            )}
            {kind === "large" && !url && !uploading && "Large picture"}
            {uploading && (
              <span role="status" className={cn("flex items-center justify-center text-white", url && "absolute inset-0 bg-black/55")}>
                <Spinner className="size-4" />
                <span className="sr-only">Uploading</span>
              </span>
            )}
          </button>
        )}
      </PopoverTrigger>
      <PopoverContent align={kind === "corner" && !row ? "end" : "start"} className="w-72 max-w-[calc(100vw-2rem)] p-1">
        <PictureList choices={choices} value={value} onPick={pick} onOwn={onUpload && findPicture} canChoose={Boolean(choose)} uploading={uploading} error={error} />
      </PopoverContent>
      <FileInput ref={fileInput} onFile={take} />
    </Popover>
  );
}
