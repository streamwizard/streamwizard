"use client";

import { useRef, type RefObject } from "react";
import { ChevronDown, FileUp, FolderUp, Upload } from "lucide-react";
import { Button, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger, cn } from "@repo/ui";
import { fileInputAccept, type AssetKind } from "@/lib/media/asset-mime";
import { filesFromInput, type PickedFile } from "@/lib/media/media-upload";

type OnPick = (files: PickedFile[]) => void;

interface HiddenInputProps {
  inputRef: RefObject<HTMLInputElement | null>;
  folder?: boolean;
  kinds?: AssetKind[];
  onPick: OnPick;
}

function HiddenInput({ inputRef, folder = false, kinds, onPick }: HiddenInputProps) {
  return (
    <input
      ref={(el) => {
        inputRef.current = el;
        // Not in React's input types; every current browser knows it.
        if (folder) el?.setAttribute("webkitdirectory", "");
      }}
      type="file"
      multiple
      accept={folder ? undefined : fileInputAccept(kinds)}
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
  /** What the window of the browser offers. Left out: everything the library takes. */
  kinds?: AssetKind[];
  variant?: "default" | "outline";
}

export function UploadButton({ onPick, folders = false, kinds, variant = "default" }: UploadButtonProps) {
  const files = useRef<HTMLInputElement | null>(null);
  const folder = useRef<HTMLInputElement | null>(null);
  return (
    <>
      <Button type="button" variant={variant} className={cn("h-11 md:h-9", folders && "md:hidden")} onClick={() => files.current?.click()}>
        <Upload /> Upload files
      </Button>
      <HiddenInput inputRef={files} kinds={kinds} onPick={onPick} />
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
