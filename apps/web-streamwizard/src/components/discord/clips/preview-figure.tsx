import type { ReactNode } from "react";

export function PreviewFigure({ caption, children }: { caption: string; children: ReactNode }) {
  return (
    <figure className="space-y-2">
      <figcaption className="text-muted-foreground text-xs" data-record="true">
        {caption}
      </figcaption>
      {children}
    </figure>
  );
}
