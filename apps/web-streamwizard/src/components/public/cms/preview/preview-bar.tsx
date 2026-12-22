import { PreviewNav, type PreviewNavProps } from "./preview-nav";

interface PreviewBarProps extends PreviewNavProps {
  notice: string;
}

/** The line above a preview, with the way to its other pages. */
export function PreviewBar({ notice, ...nav }: PreviewBarProps) {
  return (
    <div className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1 border-b border-amber-400/30 bg-amber-400/10 px-4 py-2 text-center text-sm text-foreground">
      <p role="status">{notice}</p>
      <PreviewNav {...nav} />
    </div>
  );
}
