"use client";

import { BANNER_IMAGE_TYPES } from "@repo/discord-message";

interface FileInputProps {
  ref: React.Ref<HTMLInputElement>;
  onFile: (file: File | undefined) => void;
}

/** Asks for a picture where the app has no window of its own for that. Click it through `ref`. */
export const FileInput = ({ ref, onFile }: FileInputProps) => (
  <input
    ref={ref}
    type="file"
    accept={Object.keys(BANNER_IMAGE_TYPES).join(",")}
    className="hidden"
    onChange={(e) => {
      onFile(e.target.files?.[0]);
      // The same file can be picked again.
      e.target.value = "";
    }}
  />
);
