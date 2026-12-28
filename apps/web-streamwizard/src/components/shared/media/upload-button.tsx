"use client";

import { useRef, type RefObject } from "react";
import { ChevronDown, FileUp, FolderUp, Upload } from "lucide-react";
import { Button, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger, cn } from "@repo/ui";
import { filesFromInput, type PickedFile } from "@/lib/media/media-upload";

type OnPick = (files: PickedFile[]) => void;

interface HiddenInputProps {
  inputRef: RefObject<HTMLInputElement | null>;
  folder?: boolean;
  onPick: OnPick;
}

function HiddenInput({ inputRef, folder = false, onPick }: HiddenInputProps) {
  return (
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
  );
}

interface UploadButtonProps {
  onPick: OnPick;
  /**
   * Also offers a whole folder. A browser's window picks files or a folder,
   * never both, so that takes a menu. Phones can't pick a folder and go
   * straight to the files.
   */
  folders?: boolean;
  variant?: "default" | "outline";
}

export function UploadButton({ onPick, folders = false, variant = "default" }: UploadButtonProps) {
  const files = useRef<HTMLInputElement | null>(null);
  const folder = useRef<HTMLInputElement | null>(null);
  return (
    <>
      <Button type="button" variant={variant} className={cn("h-11 md:h-9", folders && "md:hidden")} onClick={() => files.current?.click()}>
        <Upload /> Upload files
      </Button>
      <HiddenInput inputRef={files} onPick={onPick} />
      {folders && (
        <>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button type="button" variant={variant} className="max-md:hidden">
                <Upload /> Upload <ChevronDown />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onSelect={() => files.current?.click()}>
                <FileUp /> Files
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => folder.current?.click()}>
                <FolderUp /> Folder
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <HiddenInput inputRef={folder} folder onPick={onPick} />
        </>
      )}
    </>
  );
}
