import { previewNotice } from "@/lib/cms/preview-page";
import { PreviewNav } from "./preview-nav";

interface PreviewBarProps {
  token: string;
  view: "page" | "sharing";
  live: boolean;
  /** Shown inside the editor, which has its own switch between the two. */
  framed: boolean;
}

/** The line above a preview, with the way to its other page. */
export function PreviewBar({ live, ...nav }: PreviewBarProps) {
  return (
    <div className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1 border-b border-amber-400/30 bg-amber-400/10 px-4 py-2 text-center text-sm text-foreground">
      <p role="status">{previewNotice(live)}</p>
      <PreviewNav {...nav} />
    </div>
  );
}
