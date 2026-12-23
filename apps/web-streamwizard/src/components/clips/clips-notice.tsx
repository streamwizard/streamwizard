import { FolderX } from "lucide-react";
import type { ReactNode } from "react";

/** Shown in place of the clips when there are none to show. */
export function ClipsNotice({ message, children }: { message: string; children?: ReactNode }) {
  return (
    <div className="mt-32 flex flex-col items-center justify-center space-y-4 p-6 text-center">
      <FolderX className="h-16 w-16 text-muted-foreground" />
      <p className="text-muted-foreground">{message}</p>
      {children}
    </div>
  );
}

export const CLIPS_LOAD_ERROR = "Couldn't load your clips. Reload the page to try again.";
export const NO_CLIPS_FOR_FILTERS = "No clips match these filters. Try removing one.";
