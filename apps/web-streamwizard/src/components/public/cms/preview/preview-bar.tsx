import Link from "next/link";
import { cn } from "@/lib/utils";
import { previewNotice } from "@/lib/cms/preview-page";

interface PreviewBarProps {
  token: string;
  view: "page" | "sharing";
  live: boolean;
  /** Shown inside the editor, which has its own switch between the two. */
  framed: boolean;
}

/** The line above a preview, with the way to its other page. */
export function PreviewBar({ token, view, live, framed }: PreviewBarProps) {
  const pages = [
    { id: "page", name: "The page", href: `/preview/${token}` },
    { id: "sharing", name: "Shared and in lists", href: `/preview/${token}/sharing` },
  ];
  return (
    <div className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1 border-b border-amber-400/30 bg-amber-400/10 px-4 py-2 text-center text-sm text-foreground">
      <p role="status">{previewNotice(live)}</p>
      {!framed && (
        <nav aria-label="Preview" className="flex gap-1">
          {pages.map(({ id, name, href }) => (
            <Link
              key={id}
              href={href}
              prefetch={false}
              aria-current={id === view ? "page" : undefined}
              className={cn(
                "rounded-md px-2 py-1.5 underline-offset-4",
                id === view ? "bg-amber-400/15 font-medium" : "underline hover:bg-amber-400/10",
              )}
            >
              {name}
            </Link>
          ))}
        </nav>
      )}
    </div>
  );
}
