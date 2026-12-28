"use client";

import { useRef } from "react";
import { FolderUp, Upload } from "lucide-react";
import { Button } from "@repo/ui";
import { filesFromInput, type PickedFile } from "@/lib/media/media-upload";

interface UploadButtonProps {
  onPick: (files: PickedFile[]) => void;
  /** Picks a whole folder. Phones can't, so it isn't there on a small screen. */
  folder?: boolean;
  variant?: "default" | "outline";
}

export function UploadButton({ onPick, folder = false, variant = "default" }: UploadButtonProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  return (
    <>
      <Button type="button" variant={variant} className={folder ? "max-md:hidden" : "h-11 md:h-9"} onClick={() => inputRef.current?.click()}>
        {folder ? <FolderUp /> : <Upload />}
        {folder ? "Upload folder" : "Upload files"}
      </Button>
      <input
        ref={(el) => {
          inputRef.current = el;
          // Not in React's input types; every current browser knows it.
          if (folder) el?.setAttribute("webkitdirectory", "");
        }}
        type="file"
        multiple
        accept={folder ? undefined : "image/*,audio/*,video/*,.json,.woff,.woff2,font/woff,font/woff2"}
        className="hidden"
        tabIndex={-1}
        aria-hidden
        onChange={(event) => {
          if (event.target.files?.length) onPick(filesFromInput(event.target.files));
          event.target.value = "";
        }}
      />
    </>
  );
}
